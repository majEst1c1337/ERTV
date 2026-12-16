/* ==========================================================================
   ERTV MATCHROOM (HLTV MATCH PAGE), CYBERSHOKE AUTO-IMPORTER & MATCH REQUESTS
   ========================================================================== */
(() => {
  const api = () => window.ERTV;
  const hltv = () => window.ERTV_HLTV;
  const $ = (s) => document.querySelector(s);

  let activeMatchId = null;
  let activeVirtualMatch = null;
  let activeMapIndex = -1; // -1 = All Maps (or first map if only 1)
  let activeShotIndex = 0;
  let pendingImport = null; // { sourceUrl, map, scoreA, scoreB, rows: [...] }
  let pendingFocusOutcome = false;

  function compressMatchScreenshot(file) {
    return new Promise((resolve, reject) => {
      if (!file || !String(file.type || '').startsWith('image/')) {
        reject(new Error('Выберите изображение (PNG, JPG или WebP)'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Не удалось прочитать изображение'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Не удалось открыть изображение'));
        img.onload = () => {
          const maxW = 1440;
          const maxH = 1200;
          const scale = Math.min(1, maxW / Math.max(1, img.width), maxH / Math.max(1, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          let dataUrl = canvas.toDataURL('image/webp', 0.82);
          if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          }
          resolve(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function openShotLightbox(src, caption) {
    let lb = $('#csShotLightbox');
    if (!lb) {
      lb = document.createElement('div');
      lb.id = 'csShotLightbox';
      lb.className = 'cs-lightbox';
      lb.innerHTML = '<button type="button" class="cs-lightbox-close" aria-label="Закрыть">×</button><img alt="Скриншот CyberShoke"><div class="cs-lightbox-cap"></div>';
      document.body.appendChild(lb);
      lb.onclick = (e) => {
        if (e.target === lb || e.target.classList.contains('cs-lightbox-close')) {
          lb.classList.remove('show');
        }
      };
    }
    lb.querySelector('img').src = src;
    lb.querySelector('.cs-lightbox-cap').textContent = caption || 'Статистика матча CyberShoke';
    lb.classList.add('show');
  }
  let matchRequestsCache = [];
  let matchRequestsTableMissing = false;
  let matchRequestsLoadedFor = null;

  const MATCH_REQ_SQL = `create table if not exists public.match_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requester_name text not null,
  requester_contact text not null default '',
  team_name text not null,
  ready_time text not null,
  format text not null default 'BO3',
  note text not null default '',
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now()
);
alter table public.match_requests enable row level security;
create policy "Users read own match requests or admin reads all" on public.match_requests for select to authenticated using (user_id = auth.uid() or public.is_ertv_admin());
create policy "Users create own match requests" on public.match_requests for insert to authenticated with check (user_id = auth.uid());
create policy "Admins update match requests" on public.match_requests for update to authenticated using (public.is_ertv_admin()) with check (public.is_ertv_admin());
create policy "Users or admins delete match requests" on public.match_requests for delete to authenticated using (user_id = auth.uid() or public.is_ertv_admin());
grant select, insert, update, delete on public.match_requests to authenticated;`;

  function num(v, fallback = 0) {
    if (v === '' || v === null || v === undefined) return fallback;
    const n = Number(String(v).replace(',', '.').replace('%', '').trim());
    return Number.isFinite(n) ? n : fallback;
  }

  /* ==========================================================================
     1. USER-TO-OWNER MATCH REQUESTS (PROFILE INTEGRATION + OWNER INBOX)
     ========================================================================== */
  function readLocalRequests() {
    try {
      const arr = JSON.parse(localStorage.getItem('rtv-match-requests') || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveLocalRequests(list) {
    try {
      localStorage.setItem('rtv-match-requests', JSON.stringify(list));
    } catch {}
  }

  async function fetchMatchRequests(force = false) {
    const user = api().getUser();
    const supa = api().getSupa();
    if (!user) {
      matchRequestsCache = [];
      return [];
    }
    if (!force && matchRequestsLoadedFor === user.id && matchRequestsCache.length) {
      return matchRequestsCache;
    }
    if (!supa) {
      matchRequestsCache = readLocalRequests();
      matchRequestsLoadedFor = user.id;
      return matchRequestsCache;
    }
    try {
      const { data, error } = await supa
        .from('match_requests')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) {
        const msg = String(error.message || error.code || '').toLowerCase();
        if (msg.includes('match_requests') || msg.includes('42p01') || msg.includes('schema cache') || error.code === 'PGRST205') {
          matchRequestsTableMissing = true;
          matchRequestsCache = readLocalRequests();
          matchRequestsLoadedFor = user.id;
          return matchRequestsCache;
        }
        throw error;
      }
      matchRequestsTableMissing = false;
      matchRequestsCache = Array.isArray(data) ? data : [];
      matchRequestsLoadedFor = user.id;
      return matchRequestsCache;
    } catch {
      matchRequestsCache = readLocalRequests();
      return matchRequestsCache;
    }
  }

  function statusLabel(status) {
    if (status === 'accepted') return 'Принята ✓';
    if (status === 'declined') return 'Отклонена';
    return 'На рассмотрении';
  }

  function formatReqDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function renderProfileMatchRequests(root) {
    const user = api().getUser();
    if (!root || !user) return;
    const isOwner = api().isOwner();
    const { esc } = api();

    let host = root.querySelector('#profileMatchRequestsHost');
    if (!host) {
      host = document.createElement('section');
      host.id = 'profileMatchRequestsHost';
      host.className = 'profile-section';
      const firstSection = root.querySelector('.profile-section');
      if (firstSection) root.insertBefore(host, firstSection);
      else root.appendChild(host);
    }

    const paint = () => {
      const list = matchRequestsCache || [];
      const pendingCount = list.filter((r) => (r.status || 'pending') === 'pending').length;

      const cardsHtml = list.length
        ? `<div class="mreq-list">${list
            .map((r) => {
              const st = r.status || 'pending';
              return `<article class="mreq-card status-${esc(st)}">
                <div class="mreq-card-body">
                  <div class="mreq-card-top">
                    <b>${esc(r.team_name)}</b>
                    <span class="mreq-status ${esc(st)}">${statusLabel(st)}</span>
                    <span class="hltv-map-badge">${esc(r.format || 'BO3')}</span>
                  </div>
                  <div class="mreq-card-meta">
                    <span>От: ${esc(r.requester_name)}${r.requester_contact ? ' (' + esc(r.requester_contact) + ')' : ''}</span>
                    <span>Готовы играть: <strong style="color:#ffd970">${esc(r.ready_time)}</strong></span>
                    ${r.created_at ? `<span>Отправлено: ${esc(formatReqDate(r.created_at))}</span>` : ''}
                  </div>
                  ${r.note ? `<div class="mreq-card-note">${esc(r.note)}</div>` : ''}
                </div>
                <div class="mreq-card-actions">
                  ${
                    isOwner
                      ? `${st !== 'accepted' ? `<button type="button" class="secondary" data-mreq-status="${esc(r.id)}|accepted">ПРИНЯТЬ ✓</button>` : ''}
                         ${st !== 'declined' ? `<button type="button" class="hltv-mini-btn" data-mreq-status="${esc(r.id)}|declined">ОТКЛОНИТЬ</button>` : ''}
                         <button type="button" class="hltv-mini-btn" data-mreq-tomatch="${esc(r.id)}" title="Перейти к созданию матча">СОЗДАТЬ МАТЧ ↗</button>`
                      : ''
                  }
                  <button type="button" class="hltv-mini-btn danger" data-mreq-del="${esc(r.id)}" title="Удалить заявку">×</button>
                </div>
              </article>`;
            })
            .join('')}</div>`
        : `<div class="notice" style="margin-top:10px">${
            isOwner
              ? 'Входящих заявок на матчи пока нет — как только игроки отправят запрос из своего профиля, он сразу появится здесь.'
              : 'Ты ещё не отправлял заявок на матч. Нажми кнопку выше, чтобы договориться с владельцем о времени игры.'
          }</div>`;

      host.innerHTML = `
        <div class="mreq-cta-card">
          <div class="mreq-cta-copy">
            <b>Запрос на проведение матча</b>
            <span>Хочешь сыграть официальный или тренировочный матч вне турнирной сетки? Напиши владельцу сайта — укажи свою команду, кто пишет и во сколько вы готовы.</span>
          </div>
          <button type="button" class="addbtn" id="openMatchReqModal">✉ НАПИСАТЬ ВЛАДЕЛЬЦУ О МАТЧЕ</button>
        </div>
        <div class="section-head" style="margin-top:18px;margin-bottom:6px">
          <div>
            <h3 class="subhead" style="margin:0">${
              isOwner
                ? `Входящие заявки на матчи${pendingCount ? ` (${pendingCount} новых)` : ''}`
                : 'Мои заявки на матчи'
            }</h3>
            <div class="subtitle">${
              isOwner
                ? 'Все запросы от капитанов и игроков лиги на проведение матчей.'
                : 'Статус твоих обращений к владельцу лиги обновляется здесь.'
            }</div>
          </div>
          <button type="button" class="hltv-mini-btn" id="refreshMatchReqs">↻ ОБНОВИТЬ</button>
        </div>
        ${cardsHtml}
      `;

      const openBtn = host.querySelector('#openMatchReqModal');
      if (openBtn) openBtn.onclick = openMatchRequestModal;

      const refreshBtn = host.querySelector('#refreshMatchReqs');
      if (refreshBtn) {
        refreshBtn.onclick = async () => {
          await fetchMatchRequests(true);
          paint();
          api().toast('Список заявок обновлён');
        };
      }

      const sqlBtn = host.querySelector('#copyMatchReqSql');
      if (sqlBtn) {
        sqlBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(MATCH_REQ_SQL);
            api().toast('SQL скопирован! Вставь в Supabase → SQL Editor → Run');
          } catch {
            window.prompt('Скопируй SQL и выполни в Supabase SQL Editor:', MATCH_REQ_SQL);
          }
        };
      }

      host.querySelectorAll('[data-mreq-status]').forEach((btn) => {
        btn.onclick = async () => {
          const [rid, status] = btn.dataset.mreqStatus.split('|');
          const supa = api().getSupa();
          if (supa && !matchRequestsTableMissing) {
            const { error } = await supa.from('match_requests').update({ status }).eq('id', rid);
            if (error) return api().toast('Не удалось обновить статус: ' + error.message);
            await fetchMatchRequests(true);
          } else {
            const local = readLocalRequests().map((x) => (x.id === rid ? { ...x, status } : x));
            saveLocalRequests(local);
            matchRequestsCache = local;
          }
          paint();
          api().toast(status === 'accepted' ? 'Заявка принята!' : 'Заявка отклонена');
        };
      });

      host.querySelectorAll('[data-mreq-del]').forEach((btn) => {
        btn.onclick = async () => {
          const rid = btn.dataset.mreqDel;
          const supa = api().getSupa();
          if (supa && !matchRequestsTableMissing) {
            const { error } = await supa.from('match_requests').delete().eq('id', rid);
            if (error) return api().toast('Не удалось удалить: ' + error.message);
            await fetchMatchRequests(true);
          } else {
            const local = readLocalRequests().filter((x) => x.id !== rid);
            saveLocalRequests(local);
            matchRequestsCache = local;
          }
          paint();
          api().toast('Заявка удалена');
        };
      });

      host.querySelectorAll('[data-mreq-tomatch]').forEach((btn) => {
        btn.onclick = () => {
          const rid = btn.dataset.mreqTomatch;
          const req = (matchRequestsCache || []).find((x) => x.id === rid);
          if (!req) return;
          api().go('matches');
          setTimeout(() => {
            const mf = $('#matchForm');
            if (mf) {
              mf.classList.add('open');
              const teams = api().read('teams');
              const matched = teams.find(
                (t) => t.name.toLowerCase() === String(req.team_name || '').toLowerCase()
              );
              if (matched && $('#matchHome')) $('#matchHome').value = matched.id;
              if ($('#matchFormat') && ['BO1', 'BO3', 'BO5'].includes(req.format)) {
                $('#matchFormat').value = req.format;
              }
              if ($('#matchStage')) {
                $('#matchStage').value = `Запрос: ${req.ready_time}`;
              }
              mf.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }, 240);
        };
      });
    };

    paint();
    fetchMatchRequests(false).then(() => paint());
  }

  function openMatchRequestModal() {
    const user = api().getUser();
    if (!user) {
      api().toast('Войди в аккаунт, чтобы отправить заявку на матч');
      return;
    }
    const modal = $('#matchReqModal');
    const body = $('#matchReqBody');
    if (!modal || !body) return;
    const { read, esc } = api();
    const teams = read('teams');
    const defaultNick = user.user_metadata?.nickname || user.user_metadata?.name || '';

    body.innerHTML = `
      <div class="eyebrow">ERTV · ЗАПРОС ВЛАДЕЛЬЦУ</div>
      <h2 style="margin:4px 0 4px">Запросить матч</h2>
      <p style="margin:0;color:#9cb9de;font-size:13.5px">Заявка уйдёт напрямую владельцу ERTV — можно договориться о матче вне турнирной сетки.</p>
      <form id="matchReqForm">
        <div class="mreq-form-grid">
          <div class="field">
            <label>Кто пишет (ник / имя) *</label>
            <input name="requester_name" maxlength="40" value="${esc(defaultNick)}" placeholder="Твой никнейм" required>
          </div>
          <div class="field">
            <label>Контакт (Telegram / Discord)</label>
            <input name="requester_contact" maxlength="50" placeholder="@username или Discord">
          </div>
          <div class="field">
            <label>Команда *</label>
            <input name="team_name" list="mreqTeamsDatalist" maxlength="40" placeholder="Выбери или впиши название" required>
            <datalist id="mreqTeamsDatalist">
              ${teams.map((t) => `<option value="${esc(t.name)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="field">
            <label>Формат матча</label>
            <select name="format">
              <option value="BO1">BO1 (1 карта)</option>
              <option value="BO3" selected>BO3 (до 2 побед)</option>
              <option value="BO5">BO5 (до 3 побед)</option>
            </select>
          </div>
          <div class="field full">
            <label>Когда и во сколько вы готовы играть? *</label>
            <input name="ready_time" maxlength="80" placeholder="Например: Сегодня в 20:00 МСК или 18 декабря после 19:30" required>
          </div>
          <div class="field full">
            <label>Комментарий / желаемый соперник (необязательно)</label>
            <textarea name="note" maxlength="300" placeholder="Любые детали: желаемый соперник, карты, сервер CyberShoke..."></textarea>
          </div>
        </div>
        <div class="form-actions" style="margin-top:16px">
          <button type="button" class="cancel" id="cancelMatchReq">Отмена</button>
          <button type="submit" class="addbtn" id="submitMatchReq">ОТПРАВИТЬ ЗАЯВКУ ВЛАДЕЛЬЦУ</button>
        </div>
      </form>
      <div id="matchReqDoneBox" hidden style="margin-top:16px"></div>
    `;

    $('#cancelMatchReq').onclick = () => modal.classList.remove('show');
    $('#matchReqForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#submitMatchReq');
      if (btn.disabled) return;
      const fd = new FormData(e.target);
      const payload = {
        user_id: user.id,
        requester_name: String(fd.get('requester_name') || '').trim(),
        requester_contact: String(fd.get('requester_contact') || '').trim(),
        team_name: String(fd.get('team_name') || '').trim(),
        ready_time: String(fd.get('ready_time') || '').trim(),
        format: String(fd.get('format') || 'BO3'),
        note: String(fd.get('note') || '').trim(),
        status: 'pending',
      };
      if (!payload.requester_name || !payload.team_name || !payload.ready_time) {
        return api().toast('Заполни кто пишет, команду и время готовности');
      }

      btn.disabled = true;
      btn.textContent = 'ОТПРАВКА...';
      const supa = api().getSupa();
      let savedOnline = false;

      if (supa) {
        try {
          const { error } = await supa.from('match_requests').insert(payload);
          if (!error) {
            savedOnline = true;
            matchRequestsTableMissing = false;
            await fetchMatchRequests(true);
          } else {
            matchRequestsTableMissing = true;
          }
        } catch {
          matchRequestsTableMissing = true;
        }
      }

      if (!savedOnline) {
        const local = readLocalRequests();
        local.unshift({ ...payload, id: api().id(), created_at: new Date().toISOString() });
        saveLocalRequests(local);
        matchRequestsCache = local;
      }

      const summaryText = `Запрос на матч ERTV\nКоманда: ${payload.team_name}\nКто пишет: ${payload.requester_name}${payload.requester_contact ? ' (' + payload.requester_contact + ')' : ''}\nГотовы играть: ${payload.ready_time}\nФормат: ${payload.format}${payload.note ? '\nКомментарий: ' + payload.note : ''}`;

      btn.disabled = false;
      btn.textContent = 'ОТПРАВИТЬ ЗАЯВКУ ВЛАДЕЛЬЦУ';

      if (savedOnline) {
        modal.classList.remove('show');
        const profileRoot = $('#playerProfile');
        if (profileRoot) renderProfileMatchRequests(profileRoot);
        api().toast('Заявка отправлена владельцу ERTV!');
      } else {
        $('#matchReqForm').hidden = true;
        const done = $('#matchReqDoneBox');
        done.hidden = false;
        done.innerHTML = `
          <div class="mroom-import-status ok">
            <b>Заявка сформирована!</b><br>
            Скопируй её и продублируй владельцу в Telegram или Discord, чтобы он увидел сразу:
          </div>
          <pre style="margin:10px 0;padding:12px;border-radius:10px;background:rgba(4,10,22,0.9);border:1px solid rgba(200,236,255,0.2);color:#e6f2ff;white-space:pre-wrap;font-size:12.5px">${esc(summaryText)}</pre>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="addbtn" id="copyReqSummary">СКОПИРОВАТЬ ТЕКСТ</button>
            <a class="secondary" href="https://t.me/ertv_league" target="_blank" rel="noopener noreferrer" style="text-decoration:none">ОТКРЫТЬ TELEGRAM ↗</a>
            <a class="secondary" href="https://discord.gg/TJa5dBugf" target="_blank" rel="noopener noreferrer" style="text-decoration:none">ОТКРЫТЬ DISCORD ↗</a>
          </div>
        `;
        $('#copyReqSummary').onclick = async () => {
          try {
            await navigator.clipboard.writeText(summaryText);
            api().toast('Текст заявки скопирован!');
          } catch {
            api().toast('Выдели и скопируй текст вручную');
          }
        };
        const profileRoot = $('#playerProfile');
        if (profileRoot) renderProfileMatchRequests(profileRoot);
      }
    };

    modal.classList.add('show');
  }

  /* ==========================================================================
     2. CYBERSHOKE AUTO-FETCHER, JSON PARSER & BOOKMARKLET GRABBER
     ========================================================================== */
  function extractCyberShokeMatchId(url) {
    const s = String(url || '').trim();
    const m =
      s.match(/cybershoke\.(?:net|ru)\/(?:[a-z]{2}\/)?(?:match(?:es)?|lobby|game|stats\/match|profile\/match)\/([a-zA-Z0-9_-]+)/i) ||
      s.match(/[?&](?:match|matchId|id)=([a-zA-Z0-9_-]+)/i) ||
      s.match(/cybershoke\.(?:net|ru)\/.*?(\d{4,12})(?:[/?#]|$)/i);
    return m ? m[1] : '';
  }

  function normalizeMapName(raw) {
    const low = String(raw || '').toLowerCase().trim();
    const aliases = hltv().MAP_ALIASES || {};
    for (const [k, v] of Object.entries(aliases)) {
      if (low.includes(k)) return v;
    }
    return 'Dust2';
  }

  /**
   * Attempts to extract match info from arbitrary CyberShoke / CS2 JSON payloads.
   */
  function parseMatchJsonObject(obj) {
    if (!obj || typeof obj !== 'object') return null;
    // Unwrap nested data / match / response keys
    const root = obj.data?.match || obj.match || obj.data || obj;

    // 1. Check if it's our own ERTV_MATCH_JSON format
    if (Array.isArray(root.players) && root.players.length && root.players[0].kills !== undefined) {
      return {
        sourceUrl: root.sourceUrl || root.url || '',
        map: normalizeMapName(root.map || 'Dust2'),
        scoreA: num(root.scoreA, 13),
        scoreB: num(root.scoreB, 9),
        rows: root.players.map((p, idx) => ({
          side: p.side === 'B' ? 'B' : p.side === 'A' ? 'A' : idx < Math.ceil(root.players.length / 2) ? 'A' : 'B',
          rawNick: String(p.nick || p.name || p.rawNick || `Player ${idx + 1}`).trim(),
          kills: Math.max(0, Math.round(num(p.kills ?? p.k, 0))),
          deaths: Math.max(0, Math.round(num(p.deaths ?? p.d, 0))),
          assists: Math.max(0, Math.round(num(p.assists ?? p.a, 0))),
          adr: Math.round(Math.max(0, num(p.adr, 0)) * 10) / 10,
          hs: Math.round(Math.min(100, Math.max(0, num(p.hs ?? p.hsPercent, 0)))),
          kast: p.kast === '' || p.kast === undefined || p.kast === null ? '' : Math.round(num(p.kast, 0)),
        })),
      };
    }

    // 2. Generic CyberShoke-like API object (teams[0].players / teams[1].players or players array with team_id)
    const teamsArr = Array.isArray(root.teams) ? root.teams : null;
    if (teamsArr && teamsArr.length >= 2 && (Array.isArray(teamsArr[0].players) || Array.isArray(teamsArr[0].members))) {
      const rows = [];
      teamsArr.slice(0, 2).forEach((tm, tIdx) => {
        const list = tm.players || tm.members || [];
        for (const p of list) {
          const st = p.stats || p;
          const k = num(st.kills ?? st.k, 0);
          const d = num(st.deaths ?? st.d, 0);
          const a = num(st.assists ?? st.a, 0);
          const hsRaw = num(st.hs_percent ?? st.hsPercent ?? st.hs_pct ?? st.headshots_percent ?? st.hs, 0);
          const hs = hsRaw <= 1 && hsRaw > 0 ? hsRaw * 100 : hsRaw;
          rows.push({
            side: tIdx === 0 ? 'A' : 'B',
            rawNick: String(p.nickname || p.name || p.username || p.steam_name || 'Player').trim(),
            kills: Math.round(k),
            deaths: Math.round(d),
            assists: Math.round(a),
            adr: Math.round(num(st.adr ?? st.damage_per_round ?? 0, 0) * 10) / 10,
            hs: Math.round(Math.min(100, Math.max(0, hs))),
            kast: st.kast !== undefined ? Math.round(num(st.kast, 0)) : '',
          });
        }
      });
      if (rows.length) {
        return {
          sourceUrl: root.url || '',
          map: normalizeMapName(root.map || root.map_name || root.mapName || 'Dust2'),
          scoreA: num(teamsArr[0].score ?? teamsArr[0].rounds_won ?? root.score_a ?? 13, 13),
          scoreB: num(teamsArr[1].score ?? teamsArr[1].rounds_won ?? root.score_b ?? 9, 9),
          rows,
        };
      }
    }

    return null;
  }

  /**
   * Attempts direct public fetch of a CyberShoke match URL.
   * Returns { ok, parsed, reason }.
   */
  async function tryFetchCyberShokeUrl(url) {
    const cleanUrl = String(url || '').trim();
    const matchId = extractCyberShokeMatchId(cleanUrl);
    if (!matchId) {
      return { ok: false, reason: 'invalid_url' };
    }

    const candidates = [
      `https://apiv3.cybershoke.net/api/v1/match/${encodeURIComponent(matchId)}`,
      `https://cybershoke.net/api/v1/match/${encodeURIComponent(matchId)}`,
      cleanUrl,
    ];

    for (const endpoint of candidates) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5500);
        const res = await fetch(endpoint, { mode: 'cors', credentials: 'omit', signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) continue;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('json')) {
          const data = await res.json();
          const parsed = parseMatchJsonObject(data);
          if (parsed && parsed.rows.length) {
            parsed.sourceUrl = cleanUrl;
            return { ok: true, parsed };
          }
        } else {
          const text = await res.text();
          // Try __NEXT_DATA__ or embedded JSON
          const nextMatch = text.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
          if (nextMatch) {
            try {
              const json = JSON.parse(nextMatch[1]);
              const parsed = parseMatchJsonObject(json?.props?.pageProps);
              if (parsed && parsed.rows.length) {
                parsed.sourceUrl = cleanUrl;
                return { ok: true, parsed };
              }
            } catch {}
          }
          // Fallback text parse from stripped HTML
          const plain = text.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n');
          const parsedText = hltv().parseCyberShokeText(plain, 'auto');
          if (parsedText.rows.length >= 2) {
            return {
              ok: true,
              parsed: {
                sourceUrl: cleanUrl,
                map: parsedText.map || 'Dust2',
                scoreA: parsedText.scoreA ?? 13,
                scoreB: parsedText.scoreB ?? 9,
                rows: parsedText.rows,
              },
            };
          }
        }
      } catch {
        // Expected when CyberShoke blocks third-party browser CORS
      }
    }

    return { ok: false, reason: 'cors_blocked', matchId };
  }

  /**
   * Builds a 1-click CyberShoke Bookmarklet that runs inside the owner's own open
   * CyberShoke tab, reads the live scoreboard, and redirects/copies clean JSON straight into ERTV.
   */
  function buildBookmarkletHref(matchIdForReturn) {
    const baseUrl = window.location.origin + window.location.pathname;
    const code = `(function(){try{var u=location.href,t=document.body.innerText||'';var payload='ERTV_MATCH_TEXT:\\nURL:'+u+'\\n'+t;var tables=[].slice.call(document.querySelectorAll('table'));var rows=[];if(tables.length){tables.forEach(function(tb,ti){[].slice.call(tb.querySelectorAll('tbody tr')).forEach(function(tr){var c=[].slice.call(tr.querySelectorAll('td')).map(function(x){return (x.innerText||'').trim().replace(/\\s+/g,' ')});if(c.length>=7){var nick=c[0].replace(/MVP$/i,'').trim();rows.push({side:ti===0?'A':'B',nick:nick,kills:parseInt(c[2],10)||0,deaths:parseInt(c[3],10)||0,assists:parseInt(c[4],10)||0,adr:parseFloat(c[5])||0,kast:parseInt(c[6],10)||'',hs:parseInt(c[7],10)||0});}});});}var mm=t.match(/de_(inferno|mirage|dust2|ancient|anubis|nuke|train|vertigo|overpass)/i);var map=mm?mm[1]:'Dust2';var sA=13,sB=9;var tl=t.match(/12345678910(\\d+)/);var trnd=tl?parseInt(tl[1].slice(-2),10):0;var gm=[].slice.call(t.matchAll(/de_(inferno|mirage|dust2|ancient|anubis|nuke|train|vertigo|overpass)\\s+(\\d{2})(\\d{2})\\d{1,2}:\\d{2}/gi));if(gm.length){var pick=gm.find(function(x){return (parseInt(x[2],10)+parseInt(x[3],10))===trnd})||gm[0];map=pick[1];sA=parseInt(pick[2],10);sB=parseInt(pick[3],10);}if(rows.length){payload='ERTV_MATCH_JSON:'+JSON.stringify({sourceUrl:u,map:map,scoreA:sA,scoreB:sB,players:rows});}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(payload).then(function(){alert('ERTV: скопировано ('+(rows.length?rows.length+' игроков':'страница матча')+')! Вернись в ERTV и нажми «Вставить из буфера».');}).catch(function(){prompt('Скопируй для ERTV:',payload);});}else{prompt('Скопируй для ERTV:',payload);}if(rows.length&&${JSON.stringify(matchIdForReturn || '')}){var enc=btoa(unescape(encodeURIComponent(JSON.stringify({matchId:${JSON.stringify(matchIdForReturn || '')},sourceUrl:u,map:map,scoreA:sA,scoreB:sB,players:rows}))));if(enc.length<3500)window.open(${JSON.stringify(baseUrl)}+'#csimport='+enc,'_blank');}}catch(e){alert('ERTV Grabber: '+e.message);}})();`;
    return 'javascript:' + encodeURIComponent(code);
  }

  /**
   * Parses whatever the user pasted (ERTV_MATCH_JSON, raw JSON, or full CyberShoke page text).
   */
  function parseAnyInput(raw, fallbackUrl = '', colOrder = 'auto') {
    const s = String(raw || '').trim();
    if (!s) return null;

    if (s.startsWith('ERTV_MATCH_JSON:')) {
      try {
        const parsed = parseMatchJsonObject(JSON.parse(s.slice('ERTV_MATCH_JSON:'.length).trim()));
        if (parsed) {
          if (!parsed.sourceUrl) parsed.sourceUrl = fallbackUrl;
          return parsed;
        }
      } catch {}
    }

    if (s.startsWith('{') || s.startsWith('[')) {
      try {
        const parsed = parseMatchJsonObject(JSON.parse(s));
        if (parsed) {
          if (!parsed.sourceUrl) parsed.sourceUrl = fallbackUrl;
          return parsed;
        }
      } catch {}
    }

    // Extract embedded URL if present from ERTV_MATCH_TEXT
    let url = fallbackUrl;
    const urlLine = s.match(/https?:\/\/(?:www\.)?cybershoke\.net\/\S+/i);
    if (urlLine && !url) url = urlLine[0];

    const parsedText = hltv().parseCyberShokeText(s, colOrder);
    if (!parsedText.rows.length) return null;
    return {
      sourceUrl: url,
      map: parsedText.map || 'Dust2',
      scoreA: parsedText.scoreA ?? 13,
      scoreB: parsedText.scoreB ?? 9,
      roundsOverride: parsedText.roundsOverride || null,
      detectedMaps: parsedText.detectedMaps || [],
      rows: parsedText.rows,
    };
  }

  /* ==========================================================================
     3. HLTV MATCH DETAIL PAGE (#view-match)
     ========================================================================== */
  function openMatch(matchId, opts = {}) {
    activeMatchId = matchId;
    activeVirtualMatch = null;
    activeMapIndex = -1;
    activeShotIndex = 0;
    pendingImport = null;
    pendingFocusOutcome = !!opts.focusOutcome;
    api().go('match');
  }

  /**
   * Opens the Match Page from a Player's Match History row.
   * If linked to a real ERTV fixture (matchId), opens that fixture.
   * Otherwise constructs a complete Matchroom view from all players sharing the batchId/entry!
   */
  function openFromPlayerMatch(entry, playerTeamId) {
    if (!entry) return;
    const matches = api().read('matches');
    if (entry.matchId && matches.some((m) => m.id === entry.matchId)) {
      openMatch(entry.matchId);
      return;
    }

    // Build virtual match from batchId across all teams
    const teams = api().read('teams');
    const bid = entry.batchId;
    const gatheredPlayers = [];
    let teamAId = entry.teamAId || playerTeamId;
    let teamBId = entry.teamBId || '';
    let teamAName = entry.teamAName || teams.find((t) => t.id === teamAId)?.name || 'Команда A';
    let teamBName = entry.teamBName || entry.opponent || 'Соперник';

    if (bid) {
      for (const t of teams) {
        for (let i = 0; i < 5; i++) {
          const p = t.players?.[i];
          const hit = (p?.hltvMatches || []).find((x) => x.batchId === bid);
          if (hit) {
            gatheredPlayers.push({
              side: hit.side || (t.id === teamBId ? 'B' : 'A'),
              playerKey: `${t.id}:${i}`,
              teamId: t.id,
              slot: i,
              nick: p.name || `Игрок ${i + 1}`,
              country: p.country || '',
              kills: hit.kills,
              deaths: hit.deaths,
              assists: hit.assists,
              adr: hit.adr,
              hs: hit.hs,
              kast: hit.kast,
            });
          }
        }
      }
    }

    if (!gatheredPlayers.length) {
      const t = teams.find((x) => x.id === playerTeamId);
      gatheredPlayers.push({
        side: 'A',
        playerKey: `${playerTeamId}:0`,
        teamId: playerTeamId,
        slot: 0,
        nick: t?.players?.[0]?.name || 'Игрок',
        country: t?.players?.[0]?.country || '',
        kills: entry.kills,
        deaths: entry.deaths,
        assists: entry.assists,
        adr: entry.adr,
        hs: entry.hs,
        kast: entry.kast,
      });
    }

    const [sA, sB] = String(entry.score || '13:9').split(/[:\-]/);
    activeMatchId = null;
    activeVirtualMatch = {
      id: bid || entry.id,
      isVirtual: true,
      home: teamAId,
      away: teamBId,
      homeName: teamAName,
      awayName: teamBName,
      date: entry.date || '',
      format: 'BO1',
      stage: entry.event || 'Матч ERTV',
      cybershokeUrl: entry.sourceUrl || '',
      hltvMaps: [
        {
          id: entry.id,
          map: entry.map || 'CS2',
          scoreA: entry.scoreA ?? num(sA, 13),
          scoreB: entry.scoreB ?? num(sB, 9),
          rounds: entry.rounds || Math.max(1, num(sA, 13) + num(sB, 9)),
          sourceUrl: entry.sourceUrl || '',
          players: gatheredPlayers,
        },
      ],
    };
    activeMapIndex = 0;
    pendingImport = null;
    api().go('match');
  }

  function buildAggregatedMap(maps) {
    const byKey = new Map();
    let totalRounds = 0;
    let winsA = 0;
    let winsB = 0;
    for (const mp of maps) {
      const r = Math.max(1, num(mp.rounds, num(mp.scoreA, 0) + num(mp.scoreB, 0)));
      totalRounds += r;
      if (mp.scoreA > mp.scoreB) winsA++;
      else if (mp.scoreB > mp.scoreA) winsB++;

      for (const p of mp.players || []) {
        const key = p.playerKey || `${p.side}:${(p.nick || '').toLowerCase()}`;
        const c = hltv().computeMapStats({ ...p, rounds: r });
        if (!byKey.has(key)) {
          byKey.set(key, {
            ...p,
            kills: 0,
            deaths: 0,
            assists: 0,
            wAdr: 0,
            wKast: 0,
            wImpact: 0,
            wRating: 0,
            wHsKills: 0,
            rounds: 0,
          });
        }
        const acc = byKey.get(key);
        acc.kills += c.kills;
        acc.deaths += c.deaths;
        acc.assists += c.assists;
        acc.wAdr += c.adr * r;
        acc.wKast += c.kast * r;
        acc.wImpact += c.impact * r;
        acc.wRating += c.rating * r;
        acc.wHsKills += (c.hs / 100) * c.kills;
        acc.rounds += r;
      }
    }

    const players = [...byKey.values()].map((a) => {
      const r = Math.max(1, a.rounds);
      return {
        ...a,
        adr: a.wAdr / r,
        kast: a.wKast / r,
        impact: a.wImpact / r,
        rating: a.wRating / r,
        hs: a.kills > 0 ? (a.wHsKills / a.kills) * 100 : 0,
        kdDiff: a.kills - a.deaths,
      };
    });

    return {
      isAll: true,
      map: 'Все карты',
      scoreA: maps.length > 1 ? winsA : maps[0].scoreA,
      scoreB: maps.length > 1 ? winsB : maps[0].scoreB,
      rounds: totalRounds,
      players,
    };
  }

  function computeDisplayBoard(mapObj) {
    const r = Math.max(1, num(mapObj.rounds, num(mapObj.scoreA, 0) + num(mapObj.scoreB, 0)));
    const rows = (mapObj.players || []).map((p) => {
      if (mapObj.isAll) return p;
      const c = hltv().computeMapStats({ ...p, rounds: r });
      return {
        ...p,
        kills: c.kills,
        deaths: c.deaths,
        assists: c.assists,
        adr: c.adr,
        hs: c.hs,
        kast: c.kast,
        impact: c.impact,
        rating: c.rating,
        kdDiff: c.kdDiff,
      };
    });

    const teamA = rows.filter((x) => x.side !== 'B').sort((a, b) => b.rating - a.rating);
    const teamB = rows.filter((x) => x.side === 'B').sort((a, b) => b.rating - a.rating);
    const mvp = [...rows].sort((a, b) => b.rating - a.rating)[0] || null;
    return { teamA, teamB, mvp };
  }

  function renderMatchPage() {
    const host = $('#matchDetailRoot');
    if (!host) return;
    const { read, esc, flag, teamAvatar, go } = api();
    const teams = read('teams');
    const matches = read('matches');

    const match = activeMatchId ? matches.find((x) => x.id === activeMatchId) : activeVirtualMatch;
    if (!match) {
      go('matches');
      return;
    }

    const homeTeam = teams.find((t) => t.id === match.home);
    const awayTeam = teams.find((t) => t.id === match.away);
    const ev = read('events').find((e) => e.id === match.event);
    const homeName = homeTeam?.name || match.homeName || 'Команда 1';
    const awayName = awayTeam?.name || match.awayName || 'Команда 2';

    const maps = Array.isArray(match.hltvMaps) ? match.hltvMaps : [];
    const hasMaps = maps.length > 0;
    if (hasMaps && activeMapIndex >= maps.length) activeMapIndex = 0;

    const currentMapView = !hasMaps
      ? null
      : maps.length === 1
        ? maps[0]
        : activeMapIndex < 0
          ? buildAggregatedMap(maps)
          : maps[activeMapIndex];

    const homeWon = !!(match.winner && match.winner === match.home);
    const awayWon = !!(match.winner && match.winner === match.away);
    const winnerName = homeWon ? homeName : awayWon ? awayName : '';
    const loserName = homeWon ? awayName : awayWon ? homeName : '';
    const isForfeitType = /неявк|техническ|дисквалифик|dq|тп/i.test(match.outcomeLabel || '');

    // Series / main score (supports manual scoreText override like "2:1", "16:12", "1:0")
    let bigA = '—';
    let bigB = '—';
    let scoreSub = match.winner ? `ПОБЕДА ${winnerName}` : 'ЗАПЛАНИРОВАН';
    const manualScoreParts = String(match.scoreText || '').trim().match(/^(\d{1,2})\s*[:\-–]\s*(\d{1,2})$/);
    if (manualScoreParts) {
      bigA = Number(manualScoreParts[1]);
      bigB = Number(manualScoreParts[2]);
      if (hasMaps) {
        scoreSub = maps.length === 1 ? `${maps[0].map} · ПОБЕДА ${winnerName || ''}`.trim() : `${maps.length} КАРТ · ${match.format || 'BO3'}`;
      }
    } else if (hasMaps) {
      if (maps.length === 1) {
        bigA = maps[0].scoreA;
        bigB = maps[0].scoreB;
        scoreSub = `${maps[0].map} · ЗАВЕРШЁН`;
      } else {
        let wA = 0,
          wB = 0;
        for (const mp of maps) {
          if (mp.scoreA > mp.scoreB) wA++;
          else if (mp.scoreB > mp.scoreA) wB++;
        }
        bigA = wA;
        bigB = wB;
        scoreSub = `${maps.length} КАРТ · ${match.format || 'BO3'}`;
      }
    } else if (homeWon || awayWon) {
      if (isForfeitType) {
        bigA = homeWon ? 'W' : 'FF';
        bigB = awayWon ? 'W' : 'FF';
      } else {
        bigA = homeWon ? 'W' : 'L';
        bigB = awayWon ? 'W' : 'L';
      }
    }
    if (match.outcomeLabel) {
      scoreSub = match.outcomeLabel;
    }

    // Build automatic human-readable outcome explanation naming who didn't show up / lost
    let autoOutcomeText = '';
    if (match.outcomeLabel && winnerName && loserName) {
      const lbl = match.outcomeLabel.toLowerCase();
      if (lbl.includes('неявк')) {
        autoOutcomeText = `Команда ${loserName} не явилась на матч — победа присуждена ${winnerName}.`;
      } else if (lbl.includes('техническое поражение')) {
        autoOutcomeText = `Команде ${loserName} засчитано техническое поражение — победа присуждена ${winnerName}.`;
      } else if (lbl.includes('техническая победа')) {
        autoOutcomeText = `Команде ${winnerName} присуждена техническая победа над ${loserName}.`;
      } else if (lbl.includes('дисквалифик') || lbl.includes('dq')) {
        autoOutcomeText = `Команда ${loserName} дисквалифицирована — победа присуждена ${winnerName}.`;
      } else {
        autoOutcomeText = `Победитель матча: ${winnerName}.`;
      }
    }
    const finalOutcomeNote = [autoOutcomeText, match.outcomeNote || ''].filter(Boolean).join(' ');

    const dObj = match.date ? new Date(match.date) : null;
    const dateLabel =
      dObj && !isNaN(dObj)
        ? dObj.toLocaleString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : match.date || 'Дата не указана';

    const csUrl =
      (currentMapView && /^https?:\/\//i.test(currentMapView.sourceUrl || '') && currentMapView.sourceUrl) ||
      (/^https?:\/\//i.test(match.cybershokeUrl || '') && match.cybershokeUrl) ||
      '';

    const renderTeamBoard = (teamObj, fallbackName, rows, scoreVal, isWin) => {
      if (!rows.length) return '';
      return `
        <div class="hltv-table-wrap" style="margin-top:16px">
          <div class="mroom-board-head">
            <div class="mroom-board-team">
              ${teamObj ? teamAvatar(teamObj) : ''}
              <span>${esc(teamObj?.name || fallbackName)}</span>
            </div>
            <span class="hltv-score-pill ${isWin === true ? 'win' : isWin === false ? 'loss' : 'draw'}">
              ${scoreVal !== undefined ? `СЧЁТ: ${scoreVal}` : `${rows.length} ИГРОКОВ`}
            </span>
          </div>
          <table class="hltv-table">
            <thead>
              <tr>
                <th>Игрок</th>
                <th>K - D</th>
                <th>A</th>
                <th>+/-</th>
                <th>ADR</th>
                <th>HS%</th>
                <th>KAST</th>
                <th>Impact</th>
                <th>Rating 2.0</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map((p) => {
                  const tier = hltv().ratingTier(p.rating, true);
                  const diffStr = (p.kdDiff > 0 ? '+' : '') + p.kdDiff;
                  const diffColor = p.kdDiff > 0 ? '#4ade80' : p.kdDiff < 0 ? '#f87171' : '#b7d2f2';
                  const resolvedNick = p.nick || 'Игрок';
                  return `<tr>
                    <td>
                      <span style="display:inline-flex;align-items:center;gap:8px;font-weight:700;color:#fff">${p.country ? flag(p.country) : ''}<span>${esc(resolvedNick)}</span></span>
                    </td>
                    <td class="hltv-mono">${p.kills} - ${p.deaths}</td>
                    <td class="hltv-mono">${p.assists}</td>
                    <td class="hltv-mono" style="color:${diffColor};font-weight:700">${diffStr}</td>
                    <td class="hltv-mono">${p.adr.toFixed(1)}</td>
                    <td class="hltv-mono">${p.hs.toFixed(0)}%</td>
                    <td class="hltv-mono">${p.kast.toFixed(0)}%</td>
                    <td class="hltv-mono">${p.impact.toFixed(2)}</td>
                    <td><span class="hltv-map-rating ${tier}">${p.rating.toFixed(2)}</span></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    };

    const csShots = Array.isArray(match.cybershokeShots) ? match.cybershokeShots : [];
    if (activeShotIndex >= csShots.length) activeShotIndex = 0;
    const csMatchId = csUrl ? extractCyberShokeMatchId(csUrl) : '';

    const csHubHtml = `
      <section class="cs-hub-card">
        <div class="cs-hub-head">
          <div class="cs-hub-brand">
            <span class="cs-hub-bolt">⚡</span>
            <div>
              <div class="cs-hub-title">CYBERSHOKE ${csMatchId ? `· МАТЧ #${esc(csMatchId)}` : '· СТАТИСТИКА МАТЧА'}</div>
              <div class="cs-hub-sub">${
                csShots.length
                  ? 'Скриншот таблицы матча прямо с CyberShoke — нажми на картинку, чтобы приблизить.'
                  : csUrl
                    ? 'Матч привязан к платформе CyberShoke — открой подробную статистику, дуэли и 2D/3D повтор.'
                    : 'Здесь отображается превью и ссылка на историю матча на CyberShoke.'
              }</div>
            </div>
          </div>
          ${
            csUrl
              ? `<a class="cs-hub-open-btn" href="${esc(csUrl)}" target="_blank" rel="noopener noreferrer">⚡ ОТКРЫТЬ НА CYBERSHOKE ↗</a>`
              : ''
          }
        </div>

        ${
          csShots.length
            ? `<div class="cs-shots-viewer">
                ${
                  csShots.length > 1
                    ? `<div class="cs-shot-tabs">
                        ${csShots
                          .map(
                            (sh, idx) => `<button type="button" class="mroom-maptab ${idx === activeShotIndex ? 'active' : ''}" data-cs-shot-tab="${idx}">${esc(sh.label || `Скриншот ${idx + 1}`)}</button>`
                          )
                          .join('')}
                      </div>`
                    : ''
                }
                <div class="cs-shot-frame" id="csShotZoomTrigger" title="Нажми, чтобы открыть на весь экран">
                  <img src="${esc(csShots[activeShotIndex].dataUrl)}" alt="${esc(csShots[activeShotIndex].label || 'Статистика матча CyberShoke')}">
                  <span class="cs-shot-zoom-pill">🔍 НА ВЕСЬ ЭКРАН</span>
                </div>
                <div class="cs-shot-foot">
                  <span class="hltv-mono" style="color:#96b5dd;font-size:12px">${esc(csShots[activeShotIndex].label || 'Таблица матча CyberShoke')}</span>
                  <button type="button" class="hltv-mini-btn danger admin-only" data-del-shot="${esc(csShots[activeShotIndex].id)}">Удалить скриншот ×</button>
                </div>
              </div>`
            : `<div class="cs-hub-preview">
                <div class="cs-hub-preview-visual">
                  <div class="cs-hub-preview-chip">CYBERSHOKE.NET${csMatchId ? ` / MATCH #${esc(csMatchId)}` : ''}</div>
                  <div class="cs-hub-preview-teams">${esc(homeName)} <span style="color:#ffd970">VS</span> ${esc(awayName)}</div>
                  <div class="cs-hub-preview-hint">${
                    csUrl
                      ? 'Вся статистика раундов, карта, дуэли и повтор доступны по кнопке CyberShoke выше.'
                      : 'Ссылка на матч CyberShoke и скриншот статистики появятся после загрузки владельцем.'
                  }</div>
                </div>
              </div>`
        }
      </section>
    `;

    let boardHtml = csHubHtml;
    if (currentMapView) {
      const board = computeDisplayBoard(currentMapView);
      const aWin = currentMapView.scoreA > currentMapView.scoreB ? true : currentMapView.scoreA < currentMapView.scoreB ? false : null;
      const bWin = aWin === null ? null : !aWin;

      const mvpHtml = board.mvp
        ? `<div class="mroom-mvp">
            <div class="mroom-mvp-left">
              <div class="mroom-mvp-star">★</div>
              <div>
                <div style="font:700 10.5px/1 var(--mono);letter-spacing:1.4px;color:#ffd970;text-transform:uppercase">MVP МАТЧА · ${esc(currentMapView.map)}</div>
                <div style="font:700 20px/1.15 var(--display);color:#fff;margin-top:3px">${esc(board.mvp.nick || 'Игрок')}</div>
              </div>
            </div>
            <div class="mroom-mvp-stats">
              <span>Rating <strong style="color:#4ade80">${board.mvp.rating.toFixed(2)}</strong></span>
              <span>K/D <strong>${board.mvp.kills}-${board.mvp.deaths}</strong></span>
              <span>ADR <strong>${board.mvp.adr.toFixed(1)}</strong></span>
              <span>KAST <strong>${board.mvp.kast.toFixed(0)}%</strong></span>
            </div>
          </div>`
        : '';

      const mapTabsHtml =
        maps.length > 1
          ? `<div class="mroom-maptabs">
              <button type="button" class="mroom-maptab ${activeMapIndex < 0 ? 'active' : ''}" data-mroom-tab="-1">Все карты (${maps.length})</button>
              ${maps
                .map(
                  (mp, i) => `<button type="button" class="mroom-maptab ${activeMapIndex === i ? 'active' : ''}" data-mroom-tab="${i}">Карта ${i + 1}: ${esc(mp.map)} (${mp.scoreA}:${mp.scoreB})</button>`
                )
                .join('')}
            </div>`
          : `<div class="mroom-maptabs">
              ${
                Array.isArray(maps[0].detectedMaps) && maps[0].detectedMaps.length > 1
                  ? maps[0].detectedMaps
                      .map((dm) => `<span class="mroom-maptab active">${esc(dm.map)} (${dm.scoreA}:${dm.scoreB})</span>`)
                      .join('')
                  : `<span class="mroom-maptab active">Карта: ${esc(maps[0].map)} (${maps[0].scoreA}:${maps[0].scoreB})</span>`
              }
              ${!match.isVirtual ? `<button type="button" class="hltv-mini-btn danger admin-only" data-mroom-delmap="${esc(maps[0].id)}">Удалить статистику ×</button>` : ''}
            </div>`;

      const delActiveMapBtn =
        !match.isVirtual && maps.length > 1 && activeMapIndex >= 0
          ? `<div style="margin-top:10px;text-align:right"><button type="button" class="hltv-mini-btn danger admin-only" data-mroom-delmap="${esc(maps[activeMapIndex].id)}">Удалить карту ${esc(maps[activeMapIndex].map)} ×</button></div>`
          : '';

      boardHtml = `
        ${csHubHtml}
        ${mapTabsHtml}
        ${delActiveMapBtn}
        ${mvpHtml}
        ${renderTeamBoard(homeTeam, homeName, board.teamA, currentMapView.scoreA, aWin)}
        ${renderTeamBoard(awayTeam, awayName, board.teamB, currentMapView.scoreB, bWin)}
      `;
    }

    const OUTCOME_PRESETS = [
      '',
      'Техническое поражение',
      'Техническая победа',
      'Дисквалификация (DQ)',
      'Неявка соперника',
      'Победа в овертайме',
    ];
    const currentPreset = OUTCOME_PRESETS.includes(match.outcomeLabel || '') ? (match.outcomeLabel || '') : '__custom__';

    const ownerOutcomeEditorHtml = !match.isVirtual
      ? `
        <section class="mroom-outcome-editor admin-only" id="mroomOutcomeEditor">
          <div class="mroom-importer-head" style="margin-bottom:12px">
            <div>
              <div class="eyebrow">ТОЛЬКО ДЛЯ ВЛАДЕЛЬЦА · ИСХОД МАТЧА</div>
              <h3>Редактировать исход, счёт и статус матча</h3>
              <p>Можно поменять победителя, выставить точный счёт, оформить техническое поражение (ТП), дисквалификацию или вернуть матч в предстоящие.</p>
            </div>
          </div>
          <form id="mroomOutcomeForm">
            <div class="cscalc-meta-grid">
              <div class="field">
                <label>Победитель матча</label>
                <select name="winner">
                  <option value="" ${!match.winner ? 'selected' : ''}>— Не определён (матч не сыгран) —</option>
                  <option value="${esc(match.home)}" ${match.winner === match.home ? 'selected' : ''}>Победа: ${esc(homeName)}</option>
                  <option value="${esc(match.away)}" ${match.winner === match.away ? 'selected' : ''}>Победа: ${esc(awayName)}</option>
                </select>
              </div>
              <div class="field">
                <label>Счёт матча (${esc(homeName)} : ${esc(awayName)})</label>
                <input name="scoreText" maxlength="20" value="${esc(match.scoreText || '')}" placeholder="Например: 2:1 или 13:9 или 1:0">
              </div>
              <div class="field">
                <label>Особый статус исхода</label>
                <select name="outcomePreset" id="mroomOutcomePreset">
                  <option value="" ${currentPreset === '' ? 'selected' : ''}>Обычный матч</option>
                  <option value="Техническое поражение" ${currentPreset === 'Техническое поражение' ? 'selected' : ''}>Техническое поражение (ТП)</option>
                  <option value="Техническая победа" ${currentPreset === 'Техническая победа' ? 'selected' : ''}>Техническая победа (ТП)</option>
                  <option value="Дисквалификация (DQ)" ${currentPreset === 'Дисквалификация (DQ)' ? 'selected' : ''}>Дисквалификация (DQ)</option>
                  <option value="Неявка соперника" ${currentPreset === 'Неявка соперника' ? 'selected' : ''}>Неявка соперника</option>
                  <option value="Победа в овертайме" ${currentPreset === 'Победа в овертайме' ? 'selected' : ''}>Победа в овертайме</option>
                  <option value="__custom__" ${currentPreset === '__custom__' ? 'selected' : ''}>Свой статус...</option>
                </select>
              </div>
              <div class="field">
                <label>Свой статус (если выбран «Свой»)</label>
                <input name="outcomeCustom" id="mroomOutcomeCustom" maxlength="40" value="${esc(currentPreset === '__custom__' ? (match.outcomeLabel || '') : '')}" placeholder="Например: ТП (неявка)">
              </div>
              <div class="field">
                <label>Формат</label>
                <select name="format">
                  <option value="BO1" ${(match.format || 'BO3') === 'BO1' ? 'selected' : ''}>BO1</option>
                  <option value="BO3" ${(match.format || 'BO3') === 'BO3' ? 'selected' : ''}>BO3</option>
                  <option value="BO5" ${match.format === 'BO5' ? 'selected' : ''}>BO5</option>
                </select>
              </div>
              <div class="field">
                <label>Дата и время</label>
                <input name="date" type="datetime-local" value="${esc(match.date || '')}">
              </div>
              <div class="field">
                <label>Стадия / подпись</label>
                <input name="stage" maxlength="48" value="${esc(match.stage || '')}" placeholder="Например: Финал / Группа A">
              </div>
              <div class="field">
                <label>Примечание для зрителей (причина ТП и т.д.)</label>
                <input name="outcomeNote" maxlength="140" value="${esc(match.outcomeNote || '')}" placeholder="Например: Соперник не явился на сервер">
              </div>
            </div>
            <div class="form-actions" style="margin-top:12px">
              <button type="submit" class="addbtn">✓ СОХРАНИТЬ ИСХОД МАТЧА</button>
            </div>
          </form>
        </section>
      `
      : '';

    const ownerImporterHtml = !match.isVirtual
      ? `
        <section class="mroom-importer admin-only" id="mroomImporter">
          <div class="mroom-importer-head">
            <div>
              <div class="eyebrow">ТОЛЬКО ДЛЯ ВЛАДЕЛЬЦА · CYBERSHOKE ПРЕВЬЮ И СКРИНШОТ</div>
              <h3>Привязать CyberShoke и загрузить скриншот матча</h3>
              <p>Вставь ссылку на матч CyberShoke и просто закинь скриншот таблицы (Win+Shift+S → Ctrl+V сюда) — зрители сразу увидят итоги матча прямо на сайте без перехода на CyberShoke.</p>
            </div>
          </div>

          <div class="mroom-url-bar">
            <input id="mroomCsUrl" type="url" value="${esc(pendingImport?.sourceUrl || match.cybershokeUrl || '')}" placeholder="Ссылка на матч CyberShoke (например https://cybershoke.net/ru/match/14710462)">
            <button type="button" class="addbtn" id="mroomFetchBtn">🔗 СОХРАНИТЬ ССЫЛКУ</button>
          </div>

          <div id="mroomImportStatus"></div>

          <div class="cs-upload-box">
            <div class="cs-upload-top">
              <input id="csShotLabelInput" type="text" maxlength="40" placeholder="Подпись скриншота (необязательно, например: Карта 1 · Inferno)">
              <label class="secondary cs-file-btn" for="csShotFileInput">📷 ВЫБРАТЬ СКРИНШОТ</label>
              <input id="csShotFileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden>
            </div>
            <div class="cs-dropzone" id="csShotDropzone" tabindex="0">
              <b>Вставь скриншот с CyberShoke (Win+Shift+S → кликни сюда и Ctrl+V) или перетащи файл</b>
              <span>Скриншот автоматически сожмётся и сохранится для всех зрителей матча. Можно добавить несколько карт!</span>
            </div>
          </div>

          <details class="cs-advanced-details" ${pendingImport ? 'open' : ''}>
            <summary>▸ Дополнительно: разобрать текстовую таблицу CyberShoke или заполнить вручную</summary>
            <div class="mroom-grabber-bar" style="margin-top:12px">
              <div class="mroom-grabber-top">
                <span style="font:700 11px/1.2 var(--mono);letter-spacing:1px;color:#bfefff;text-transform:uppercase">Интерактивная таблица матча</span>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                  <button type="button" class="secondary" id="mroomClipboardBtn">📋 ВСТАВИТЬ С CYBERSHOKE</button>
                  <button type="button" class="secondary" id="mroomManualRosterBtn">📝 ЗАПОЛНИТЬ ВРУЧНУЮ</button>
                </div>
              </div>
              <textarea class="cscalc-textarea" id="mroomPasteArea" placeholder="Открой матч на CyberShoke → Ctrl+A, Ctrl+C → вставь сюда и нажми «Разобрать текст»."></textarea>
              <div style="display:flex;justify-content:flex-end">
                <button type="button" class="secondary" id="mroomParseAreaBtn">⚡ РАЗОБРАТЬ ТЕКСТ</button>
              </div>
            </div>
            <div id="mroomPreviewHost"></div>
          </details>
        </section>
      `
      : '';

    const homeStatusPill = homeWon
      ? '<span class="mroom-team-pill is-win">♛ ПОБЕДИТЕЛЬ</span>'
      : awayWon
        ? `<span class="mroom-team-pill is-loss">${isForfeitType ? (String(match.outcomeLabel || '').toLowerCase().includes('неявк') ? 'НЕЯВКА' : 'ТЕХ. ПОРАЖЕНИЕ') : 'ПОРАЖЕНИЕ'}</span>`
        : '';
    const awayStatusPill = awayWon
      ? '<span class="mroom-team-pill is-win">♛ ПОБЕДИТЕЛЬ</span>'
      : homeWon
        ? `<span class="mroom-team-pill is-loss">${isForfeitType ? (String(match.outcomeLabel || '').toLowerCase().includes('неявк') ? 'НЕЯВКА' : 'ТЕХ. ПОРАЖЕНИЕ') : 'ПОРАЖЕНИЕ'}</span>`
        : '';

    const bigACls = homeWon || (typeof bigA === 'number' && typeof bigB === 'number' && bigA > bigB) ? 'win' : awayWon || (typeof bigA === 'number' && typeof bigB === 'number' && bigA < bigB) ? 'loss' : '';
    const bigBCls = awayWon || (typeof bigA === 'number' && typeof bigB === 'number' && bigB > bigA) ? 'win' : homeWon || (typeof bigA === 'number' && typeof bigB === 'number' && bigB < bigA) ? 'loss' : '';

    host.innerHTML = `
      <div class="hltv-topbar">
        <button class="detail-back" type="button" id="mroomBackBtn">← К РАСПИСАНИЮ МАТЧЕЙ</button>
      </div>

      <section class="mroom-hero">
        <div class="mroom-meta-top">
          <span>${esc(ev?.name || 'МАТЧ ERTV')}${match.stage ? ' · ' + esc(match.stage) : ''}</span>
          <span>${esc(dateLabel)} · ${esc(match.format || 'BO3')}</span>
        </div>
        <div class="mroom-grid">
          <div class="mroom-team ${homeWon ? 'is-winner' : awayWon ? 'is-loser' : ''}" id="mroomHomeTeam">
            ${homeTeam ? teamAvatar(homeTeam) : ''}
            <div>
              ${homeStatusPill}
              <div class="mroom-team-name">${esc(homeName)}</div>
              <div class="mroom-team-sub">${homeTeam ? `${Number(homeTeam.vrs || 0)} ERTV Points` : 'Команда 1'}</div>
            </div>
          </div>

          <div class="mroom-scorebox">
            <div class="mroom-score-nums">
              <span class="${bigACls}">${esc(bigA)}</span>
              <span class="sep">:</span>
              <span class="${bigBCls}">${esc(bigB)}</span>
            </div>
            <div class="mroom-score-sub">${esc(scoreSub)}</div>
          </div>

          <div class="mroom-team away ${awayWon ? 'is-winner' : homeWon ? 'is-loser' : ''}" id="mroomAwayTeam">
            ${awayTeam ? teamAvatar(awayTeam) : ''}
            <div>
              ${awayStatusPill}
              <div class="mroom-team-name">${esc(awayName)}</div>
              <div class="mroom-team-sub">${awayTeam ? `${Number(awayTeam.vrs || 0)} ERTV Points` : 'Команда 2'}</div>
            </div>
          </div>
        </div>
        ${
          match.outcomeLabel || finalOutcomeNote
            ? `<div class="mroom-outcome-banner">
                ${match.outcomeLabel ? `<span class="mroom-outcome-badge">${esc(match.outcomeLabel)}</span>` : ''}
                ${finalOutcomeNote ? `<span class="mroom-outcome-note">${esc(finalOutcomeNote)}</span>` : ''}
              </div>`
            : ''
        }
      </section>

      ${ownerOutcomeEditorHtml}
      ${boardHtml}
      ${ownerImporterHtml}
    `;

    // Bind navigation
    $('#mroomBackBtn').onclick = () => go('matches');
    if (homeTeam) {
      $('#mroomHomeTeam').onclick = () => {
        api().setActiveTeam(homeTeam.id);
        go('team');
      };
    }
    if (awayTeam) {
      $('#mroomAwayTeam').onclick = () => {
        api().setActiveTeam(awayTeam.id);
        go('team');
      };
    }

    // Bind CyberShoke screenshot tabs, zoom lightbox & delete
    host.querySelectorAll('[data-cs-shot-tab]').forEach((btn) => {
      btn.onclick = () => {
        activeShotIndex = Number(btn.dataset.csShotTab);
        renderMatchPage();
      };
    });
    const zoomTrigger = $('#csShotZoomTrigger');
    if (zoomTrigger && csShots[activeShotIndex]) {
      zoomTrigger.onclick = () =>
        openShotLightbox(csShots[activeShotIndex].dataUrl, csShots[activeShotIndex].label || `${homeName} vs ${awayName}`);
    }
    host.querySelectorAll('[data-del-shot]').forEach((btn) => {
      btn.onclick = () => {
        const sid = btn.dataset.delShot;
        const allMatches = api().read('matches');
        const targetM = allMatches.find((x) => x.id === match.id);
        if (!targetM) return;
        targetM.cybershokeShots = (targetM.cybershokeShots || []).filter((s) => s.id !== sid);
        api().save('matches', allMatches);
        activeShotIndex = 0;
        api().render();
        renderMatchPage();
        api().toast('Скриншот удалён');
      };
    });

    // Bind map tabs
    host.querySelectorAll('[data-mroom-tab]').forEach((btn) => {
      btn.onclick = () => {
        activeMapIndex = Number(btn.dataset.mroomTab);
        renderMatchPage();
      };
    });

    // Bind delete map button (removes from match only)
    host.querySelectorAll('[data-mroom-delmap]').forEach((btn) => {
      btn.onclick = () => {
        const mapId = btn.dataset.mroomDelmap;
        const allMatches = api().read('matches');
        const targetM = allMatches.find((x) => x.id === match.id);
        if (!targetM) return;
        targetM.hltvMaps = (targetM.hltvMaps || []).filter((mp) => mp.id !== mapId);
        if (!targetM.hltvMaps.length) delete targetM.scoreText;
        api().save('matches', allMatches);
        activeMapIndex = 0;
        api().render();
        renderMatchPage();
        api().toast('Статистика карты удалена из матча');
      };
    });

    // Bind owner outcome editor form
    const outcomeForm = $('#mroomOutcomeForm');
    if (outcomeForm) {
      outcomeForm.onsubmit = (e) => {
        e.preventDefault();
        const fd = new FormData(outcomeForm);
        const allMatches = api().read('matches');
        const targetM = allMatches.find((x) => x.id === match.id);
        if (!targetM) return;

        const winnerVal = String(fd.get('winner') || '').trim();
        const scoreVal = String(fd.get('scoreText') || '').trim();
        const presetVal = String(fd.get('outcomePreset') || '');
        const customVal = String(fd.get('outcomeCustom') || '').trim();
        const outcomeLabel = presetVal === '__custom__' ? customVal : presetVal;
        const outcomeNote = String(fd.get('outcomeNote') || '').trim();
        const fmt = String(fd.get('format') || 'BO3');
        const dt = String(fd.get('date') || '');
        const stg = String(fd.get('stage') || '').trim();

        if (winnerVal) targetM.winner = winnerVal;
        else delete targetM.winner;

        if (scoreVal) targetM.scoreText = scoreVal;
        else delete targetM.scoreText;

        if (outcomeLabel) targetM.outcomeLabel = outcomeLabel;
        else delete targetM.outcomeLabel;

        if (outcomeNote) targetM.outcomeNote = outcomeNote;
        else delete targetM.outcomeNote;

        targetM.format = fmt;
        targetM.date = dt;
        targetM.stage = stg;

        api().save('matches', allMatches);

        // Keep tournament bracket winner synced if this match belongs to a tournament
        if (targetM.tournamentKey && targetM.event) {
          const es = api().read('events');
          const evObj = es.find((x) => x.id === targetM.event);
          if (evObj) {
            if (targetM.tournamentKey.startsWith('g')) {
              const z = targetM.tournamentKey.match(/^g(\d+)-(.+)$/);
              if (z) {
                const gi = Number(z[1]);
                const mk = z[2];
                const g = evObj.groups?.[gi];
                if (g) {
                  g.results = g.results || {};
                  if (winnerVal) g.results[mk] = winnerVal;
                  else delete g.results[mk];
                  const stageOrder = { m1: 0, m2: 0, u1: 1, l1: 1, l2: 2 };
                  for (const k of Object.keys(g.results)) {
                    if ((stageOrder[k] ?? 99) > (stageOrder[mk] ?? 99)) delete g.results[k];
                  }
                  delete evObj.playoffTeams;
                  evObj.playoffResults = {};
                }
              }
            } else {
              evObj.playoffResults = evObj.playoffResults || {};
              if (winnerVal) evObj.playoffResults[targetM.tournamentKey] = winnerVal;
              else delete evObj.playoffResults[targetM.tournamentKey];
              if (targetM.tournamentKey === 'p1' || targetM.tournamentKey === 'p2') {
                delete evObj.playoffResults.pf;
              }
            }
            api().save('events', es);
          }
        }

        api().render();
        renderMatchPage();
        api().toast('Исход матча сохранён!');
      };

      if (pendingFocusOutcome) {
        pendingFocusOutcome = false;
        setTimeout(() => {
          $('#mroomOutcomeEditor')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 220);
      }
    }

    // Bind owner auto-importer
    if (!match.isVirtual && $('#mroomImporter')) {
      bindMatchImporter(match, homeTeam, awayTeam);
    }
  }

  function preparePendingImport(parsed, match, homeTeam, awayTeam) {
    const allPlayers = hltv().getAllRosterPlayers();
    const prefTeams = [match.home, match.away].filter(Boolean);
    const half = Math.ceil(parsed.rows.length / 2);

    pendingImport = {
      sourceUrl: parsed.sourceUrl || $('#mroomCsUrl')?.value?.trim() || '',
      map: parsed.map || 'Dust2',
      scoreA: parsed.scoreA ?? 13,
      scoreB: parsed.scoreB ?? 9,
      roundsOverride: parsed.roundsOverride || null,
      detectedMaps: parsed.detectedMaps || [],
      rows: parsed.rows.map((r, idx) => {
        const key = r.playerKey || hltv().matchPlayerKey(r.rawNick, allPlayers, prefTeams);
        let side = r.side || (idx < half ? 'A' : 'B');
        return {
          side,
          playerKey: key,
          rawNick: r.rawNick || `Игрок ${idx + 1}`,
          kills: r.kills ?? 0,
          deaths: r.deaths ?? 0,
          assists: r.assists ?? 0,
          adr: r.adr ?? 0,
          hs: r.hs ?? 0,
          kast: r.kast ?? '',
        };
      }),
    };
  }

  function bindMatchImporter(match, homeTeam, awayTeam) {
    const { read, esc, toast } = api();
    const statusEl = $('#mroomImportStatus');
    const previewHost = $('#mroomPreviewHost');

    const setStatus = (html, cls = '') => {
      if (!statusEl) return;
      statusEl.innerHTML = `<div class="mroom-import-status ${cls}">${html}</div>`;
    };

    const renderPreview = () => {
      if (!previewHost) return;
      if (!pendingImport || !pendingImport.rows.length) {
        previewHost.innerHTML = '';
        return;
      }
      const rounds = Math.max(
        1,
        num(pendingImport.roundsOverride, 0) > 0
          ? num(pendingImport.roundsOverride, 24)
          : num(pendingImport.scoreA, 13) + num(pendingImport.scoreB, 9)
      );

      const mapOptions = hltv().CS2_MAPS.includes(pendingImport.map)
        ? hltv().CS2_MAPS
        : [pendingImport.map, ...hltv().CS2_MAPS];

      previewHost.innerHTML = `
        <div style="margin-top:16px;padding-top:16px;border-top:1px solid rgba(200,236,255,0.16)">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">
            <b style="font:700 15px/1 var(--display);letter-spacing:0.6px;text-transform:uppercase;color:#4ade80">✓ ТАБЛИЦА ГОТОВА (${pendingImport.rows.length} ИГРОКОВ · ${rounds} РАУНДОВ)</b>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <button type="button" class="hltv-mini-btn" id="mpSwapSides" title="Поменять Team A и Team B местами">⇄ Поменять команды</button>
              <select id="mpMap" style="padding:7px 10px;border-radius:8px;background:#040a16;border:1px solid rgba(200,236,255,0.24);color:#fff">
                ${mapOptions.map((m) => `<option value="${esc(m)}" ${m === pendingImport.map ? 'selected' : ''}>${esc(m)}</option>`).join('')}
              </select>
              <span class="hltv-mono" style="color:#96b5dd">${esc(homeTeam?.name || 'A')}</span>
              <input id="mpScoreA" type="number" min="0" max="60" value="${pendingImport.scoreA}" style="width:58px;padding:7px;text-align:center;border-radius:8px;background:#040a16;border:1px solid rgba(200,236,255,0.24);color:#fff;font-family:var(--mono)">
              <span class="hltv-mono">:</span>
              <input id="mpScoreB" type="number" min="0" max="60" value="${pendingImport.scoreB}" style="width:58px;padding:7px;text-align:center;border-radius:8px;background:#040a16;border:1px solid rgba(200,236,255,0.24);color:#fff;font-family:var(--mono)">
              <span class="hltv-mono" style="color:#96b5dd">${esc(awayTeam?.name || 'B')}</span>
            </div>
          </div>

          <div class="cscalc-table-wrap">
            <table class="cscalc-table">
              <thead>
                <tr>
                  <th>Команда</th>
                  <th>Никнейм игрока</th>
                  <th>K</th>
                  <th>D</th>
                  <th>A</th>
                  <th>ADR</th>
                  <th>HS%</th>
                  <th>KAST%</th>
                  <th>Rating 2.0</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${pendingImport.rows
                  .map((r, i) => {
                    const c = hltv().computeMapStats({ ...r, rounds });
                    const tier = hltv().ratingTier(c.rating, true);
                    return `<tr data-prow="${i}">
                      <td>
                        <select class="side-sel" data-pf="side">
                          <option value="A" ${r.side === 'A' ? 'selected' : ''}>${esc(homeTeam?.name?.slice(0, 12) || 'Team A')}</option>
                          <option value="B" ${r.side === 'B' ? 'selected' : ''}>${esc(awayTeam?.name?.slice(0, 12) || 'Team B')}</option>
                        </select>
                      </td>
                      <td><input type="text" data-pf="rawNick" value="${esc(r.rawNick)}" style="min-width:140px;font-family:var(--sans)" placeholder="Ник игрока"></td>
                      <td><input class="num" type="number" min="0" max="200" data-pf="kills" value="${r.kills}"></td>
                      <td><input class="num" type="number" min="0" max="200" data-pf="deaths" value="${r.deaths}"></td>
                      <td><input class="num" type="number" min="0" max="120" data-pf="assists" value="${r.assists}"></td>
                      <td><input class="num" type="number" min="0" max="300" step="0.1" data-pf="adr" value="${r.adr}"></td>
                      <td><input class="num" type="number" min="0" max="100" step="1" data-pf="hs" value="${r.hs}"></td>
                      <td><input class="num" type="number" min="0" max="100" step="1" data-pf="kast" value="${r.kast}" placeholder="Авто"></td>
                      <td><span class="hltv-map-rating ${tier}" data-pout="rating">${c.rating.toFixed(2)}</span></td>
                      <td><button type="button" class="hltv-mini-btn danger" data-del-prow="${i}" title="Удалить строку">×</button></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
            <label class="mroom-check">
              <input type="checkbox" id="mpSetWinner" checked>
              Обновить победителя матча по счёту
            </label>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="secondary" id="mpAddRow">+ Игрок</button>
              <button type="button" class="cancel" id="mpDiscard">Очистить</button>
              <button type="button" class="addbtn" id="mpApplyBtn">✓ СОХРАНИТЬ СТАТИСТИКУ МАТЧА</button>
            </div>
          </div>
        </div>
      `;

      $('#mpSwapSides').onclick = () => {
        const tmp = pendingImport.scoreA;
        pendingImport.scoreA = pendingImport.scoreB;
        pendingImport.scoreB = tmp;
        if (Array.isArray(pendingImport.detectedMaps)) {
          pendingImport.detectedMaps = pendingImport.detectedMaps.map((m) => ({
            ...m,
            scoreA: m.scoreB,
            scoreB: m.scoreA,
          }));
        }
        pendingImport.rows.forEach((r) => {
          r.side = r.side === 'A' ? 'B' : 'A';
        });
        renderPreview();
      };

      $('#mpAddRow').onclick = () => {
        pendingImport.rows.push({
          side: 'A',
          playerKey: '',
          rawNick: '',
          kills: 0,
          deaths: 0,
          assists: 0,
          adr: 0,
          hs: 0,
          kast: '',
        });
        renderPreview();
      };

      $('#mpMap').onchange = () => {
        pendingImport.map = $('#mpMap').value;
      };
      $('#mpScoreA').oninput = () => {
        pendingImport.scoreA = num($('#mpScoreA').value, 0);
        pendingImport.roundsOverride = null;
        renderPreview();
      };
      $('#mpScoreB').oninput = () => {
        pendingImport.scoreB = num($('#mpScoreB').value, 0);
        pendingImport.roundsOverride = null;
        renderPreview();
      };

      previewHost.querySelectorAll('tr[data-prow]').forEach((tr) => {
        const idx = Number(tr.dataset.prow);
        const updateRatingCell = () => {
          const rNow = Math.max(
            1,
            num(pendingImport.roundsOverride, 0) > 0
              ? num(pendingImport.roundsOverride, 24)
              : num(pendingImport.scoreA, 13) + num(pendingImport.scoreB, 9)
          );
          const c = hltv().computeMapStats({ ...pendingImport.rows[idx], rounds: rNow });
          const cell = tr.querySelector('[data-pout="rating"]');
          if (cell) {
            cell.textContent = c.rating.toFixed(2);
            cell.className = `hltv-map-rating ${hltv().ratingTier(c.rating, true)}`;
          }
        };
        tr.querySelector('[data-pf="side"]').onchange = (e) => {
          pendingImport.rows[idx].side = e.target.value;
        };
        const nickInp = tr.querySelector('[data-pf="rawNick"]');
        if (nickInp) {
          nickInp.oninput = () => {
            pendingImport.rows[idx].rawNick = nickInp.value;
            pendingImport.rows[idx].playerKey = hltv().matchPlayerKey(
              nickInp.value,
              hltv().getAllRosterPlayers(),
              [match.home, match.away].filter(Boolean)
            );
          };
        }
        const delBtn = tr.querySelector('[data-del-prow]');
        if (delBtn) {
          delBtn.onclick = () => {
            pendingImport.rows.splice(idx, 1);
            renderPreview();
          };
        }
        ['kills', 'deaths', 'assists', 'adr', 'hs', 'kast'].forEach((f) => {
          const inp = tr.querySelector(`[data-pf="${f}"]`);
          if (inp) {
            inp.oninput = () => {
              pendingImport.rows[idx][f] = f === 'kast' && inp.value.trim() === '' ? '' : num(inp.value, 0);
              updateRatingCell();
            };
          }
        });
      });

      $('#mpDiscard').onclick = () => {
        pendingImport = null;
        renderPreview();
      };

      $('#mpApplyBtn').onclick = () => {
        applyPendingImportToMatch(match, homeTeam, awayTeam, $('#mpSetWinner').checked);
      };
    };

    if (pendingImport) renderPreview();

    // 1. Save CyberShoke match link directly onto the match
    $('#mroomFetchBtn').onclick = () => {
      const url = $('#mroomCsUrl').value.trim();
      if (!url || !/^https?:\/\//i.test(url)) return toast('Вставь полную ссылку https://cybershoke.net/...');
      const matchId = extractCyberShokeMatchId(url);
      const allMatches = api().read('matches');
      const targetM = allMatches.find((x) => x.id === match.id);
      if (targetM) {
        targetM.cybershokeUrl = url;
        api().save('matches', allMatches);
        api().render();
        renderMatchPage();
      }
      toast(`Ссылка CyberShoke${matchId ? ' #' + matchId : ''} сохранена!`);
    };

    // 1b. Screenshot upload via File input, Drag & Drop, or Ctrl+V Paste!
    const handleShotFile = async (file) => {
      if (!file) return;
      try {
        setStatus('Сжимаю и сохраняю скриншот...', '');
        const dataUrl = await compressMatchScreenshot(file);
        const allMatches = api().read('matches');
        const targetM = allMatches.find((x) => x.id === match.id);
        if (!targetM) return;
        if (!Array.isArray(targetM.cybershokeShots)) targetM.cybershokeShots = [];
        const label = ($('#csShotLabelInput')?.value || '').trim() || `Статистика ${targetM.cybershokeShots.length + 1}`;
        targetM.cybershokeShots.push({ id: api().id(), label, dataUrl });
        api().save('matches', allMatches);
        activeShotIndex = targetM.cybershokeShots.length - 1;
        api().render();
        renderMatchPage();
        toast('Скриншот матча сохранён и виден всем зрителям!');
      } catch (err) {
        setStatus(err?.message || 'Не удалось обработать скриншот', 'warn');
        toast('Не удалось загрузить скриншот');
      }
    };

    const fileInp = $('#csShotFileInput');
    if (fileInp) {
      fileInp.onchange = () => {
        const f = fileInp.files?.[0];
        if (f) handleShotFile(f);
        fileInp.value = '';
      };
    }

    const dropzone = $('#csShotDropzone');
    if (dropzone) {
      dropzone.ondragover = (e) => {
        e.preventDefault();
        dropzone.classList.add('is-over');
      };
      dropzone.ondragleave = () => dropzone.classList.remove('is-over');
      dropzone.ondrop = (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-over');
        const f = e.dataTransfer?.files?.[0];
        if (f) handleShotFile(f);
      };
      dropzone.onpaste = (e) => {
        const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
        if (item) {
          e.preventDefault();
          handleShotFile(item.getAsFile());
        }
      };
      dropzone.onclick = () => fileInp?.click();
    }

    // Also allow Ctrl+V image paste anywhere on the Match Page while in admin mode!
    if (window._ertvMatchPasteHandler) {
      document.removeEventListener('paste', window._ertvMatchPasteHandler);
    }
    window._ertvMatchPasteHandler = (e) => {
      if (!$('#view-match')?.classList.contains('active') || !api().isAdmin()) return;
      const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        handleShotFile(item.getAsFile());
      }
    };
    document.addEventListener('paste', window._ertvMatchPasteHandler);

    // 2. Clipboard instant paste + auto-parse
    $('#mroomClipboardBtn').onclick = async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (!clip || !clip.trim()) return toast('Буфер обмена пустой');
        $('#mroomPasteArea').value = clip;
        const parsed = parseAnyInput(clip, $('#mroomCsUrl').value.trim(), 'auto');
        if (!parsed) {
          setStatus('Не удалось найти таблицу игроков в буфере — скопируй страницу матча CyberShoke (Ctrl+A → Ctrl+C).', 'warn');
          return;
        }
        if (parsed.sourceUrl) $('#mroomCsUrl').value = parsed.sourceUrl;
        preparePendingImport(parsed, match, homeTeam, awayTeam);
        setStatus(
          `<b>Автоматически распознано из буфера!</b> Карта: <b>${esc(pendingImport.map)}</b> · Счёт: <b>${pendingImport.scoreA}:${pendingImport.scoreB}</b> · Игроков: <b>${pendingImport.rows.length}</b>.`,
          'ok'
        );
        renderPreview();
      } catch {
        toast('Разреши доступ к буферу или вставь через Ctrl+V в поле ниже');
        $('#mroomPasteArea')?.focus();
      }
    };

    // 3. Parse pasted textarea
    $('#mroomParseAreaBtn').onclick = () => {
      const txt = $('#mroomPasteArea').value;
      if (!txt.trim()) return toast('Сначала вставь данные со страницы CyberShoke');
      const parsed = parseAnyInput(txt, $('#mroomCsUrl').value.trim(), 'auto');
      if (!parsed) {
        setStatus('Не удалось распознать таблицу игроков — скопируй страницу матча CyberShoke (Ctrl+A → Ctrl+C) или нажми «Заполнить из составов».', 'warn');
        return;
      }
      if (parsed.sourceUrl) $('#mroomCsUrl').value = parsed.sourceUrl;
      preparePendingImport(parsed, match, homeTeam, awayTeam);
      setStatus(
        `<b>Готово!</b> Распознано игроков: <b>${pendingImport.rows.length}</b> · Карта: <b>${esc(pendingImport.map)}</b> (${pendingImport.scoreA}:${pendingImport.scoreB}).`,
        'ok'
      );
      renderPreview();
    };

    // 4. Direct manual fill from match rosters
    const manualBtn = $('#mroomManualRosterBtn');
    if (manualBtn) {
      manualBtn.onclick = () => {
        const rows = [];
        const pushTeam = (tObj, side) => {
          if (!tObj) return;
          for (let i = 0; i < 5; i++) {
            const p = tObj.players?.[i];
            const nick = typeof p === 'string' ? p : p?.name || `Игрок ${i + 1}`;
            rows.push({ side, playerKey: `${tObj.id}:${i}`, rawNick: nick, kills: 0, deaths: 0, assists: 0, adr: 0, hs: 0, kast: '' });
          }
        };
        pushTeam(homeTeam, 'A');
        pushTeam(awayTeam, 'B');
        pendingImport = {
          sourceUrl: $('#mroomCsUrl')?.value?.trim() || match.cybershokeUrl || '',
          map: 'Dust2',
          scoreA: 13,
          scoreB: 9,
          roundsOverride: null,
          rows,
        };
        setStatus('Составы обеих команд подставлены — введи счёт и цифры K/D/A/ADR/HS%, затем нажми «Применить».', 'ok');
        renderPreview();
      };
    }
  }

  function applyPendingImportToMatch(match, homeTeam, awayTeam, autoSetWinner) {
    if (!pendingImport || !pendingImport.rows.length) return;
    const { read, save, render, toast, id } = api();

    const allMatches = read('matches');
    const targetM = allMatches.find((x) => x.id === match.id);
    if (!targetM) return;

    const allTeams = read('teams');
    const scoreA = Math.max(0, Math.round(num(pendingImport.scoreA, 13)));
    const scoreB = Math.max(0, Math.round(num(pendingImport.scoreB, 9)));
    const rounds = Math.max(
      1,
      num(pendingImport.roundsOverride, 0) > 0 ? Math.round(num(pendingImport.roundsOverride, 24)) : scoreA + scoreB
    );
    const mapName = pendingImport.map || 'Dust2';
    const sourceUrl = pendingImport.sourceUrl || $('#mroomCsUrl')?.value?.trim() || targetM.cybershokeUrl || '';
    const mapRecordId = id();

    const playersBoard = pendingImport.rows.map((r) => {
      let nick = r.rawNick;
      let country = '';
      if (r.playerKey && r.playerKey.includes(':')) {
        const [tid, slotStr] = r.playerKey.split(':');
        const t = allTeams.find((x) => x.id === tid);
        const p = t?.players?.[Number(slotStr)];
        if (p) {
          nick = p.name || nick;
          country = p.country || '';
        }
      }
      return {
        side: r.side,
        playerKey: r.playerKey || '',
        nick,
        country,
        kills: Math.max(0, Math.round(num(r.kills, 0))),
        deaths: Math.max(0, Math.round(num(r.deaths, 0))),
        assists: Math.max(0, Math.round(num(r.assists, 0))),
        adr: Math.round(Math.max(0, num(r.adr, 0)) * 10) / 10,
        hs: Math.round(Math.min(100, Math.max(0, num(r.hs, 0)))),
        kast: r.kast === '' || r.kast === undefined || r.kast === null ? '' : Math.round(num(r.kast, 0)),
      };
    });

    if (!Array.isArray(targetM.hltvMaps)) targetM.hltvMaps = [];
    targetM.hltvMaps.push({
      id: mapRecordId,
      map: mapName,
      scoreA,
      scoreB,
      rounds,
      detectedMaps: Array.isArray(pendingImport.detectedMaps) ? pendingImport.detectedMaps : [],
      sourceUrl,
      players: playersBoard,
    });

    if (sourceUrl) targetM.cybershokeUrl = sourceUrl;

    // Update series score text & optional winner
    if (targetM.hltvMaps.length === 1) {
      targetM.scoreText = `${scoreA}:${scoreB}`;
      if (autoSetWinner && scoreA !== scoreB) {
        targetM.winner = scoreA > scoreB ? targetM.home : targetM.away;
      }
    } else {
      let wA = 0,
        wB = 0;
      for (const mp of targetM.hltvMaps) {
        if (mp.scoreA > mp.scoreB) wA++;
        else if (mp.scoreB > mp.scoreA) wB++;
      }
      targetM.scoreText = `${wA}:${wB}`;
      if (autoSetWinner && wA !== wB) {
        targetM.winner = wA > wB ? targetM.home : targetM.away;
      }
    }

    // Save match scoreboard ONLY (no per-player stats stored on teams)
    save('matches', allMatches);
    pendingImport = null;
    activeMapIndex = targetM.hltvMaps.length - 1;
    render();
    renderMatchPage();
    toast('Статистика матча сохранена и доступна всем зрителям!');
  }

  /* ==========================================================================
     4. HASH IMPORT HANDLER (FROM ERTV CYBERSHOKE GRABBER BOOKMARKLET)
     ========================================================================== */
  function checkHashImport() {
    const h = String(window.location.hash || '');
    if (!h.startsWith('#csimport=')) return;
    try {
      const b64 = h.slice('#csimport='.length);
      const jsonStr = decodeURIComponent(escape(atob(b64)));
      const data = JSON.parse(jsonStr);
      history.replaceState(null, '', window.location.pathname + window.location.search);
      const parsed = parseMatchJsonObject(data);
      if (parsed && data.matchId) {
        const match = api().read('matches').find((x) => x.id === data.matchId);
        if (match) {
          const teams = api().read('teams');
          activeMatchId = match.id;
          activeVirtualMatch = null;
          preparePendingImport(
            parsed,
            match,
            teams.find((t) => t.id === match.home),
            teams.find((t) => t.id === match.away)
          );
          api().go('match');
          api().toast('Данные с CyberShoke приняты! Проверь и нажми «Применить».');
        }
      }
    } catch {}
  }

  document.addEventListener('DOMContentLoaded', () => {
    const m = $('#matchReqModal');
    const closeBtn = $('#closeMatchReq');
    if (closeBtn && m) closeBtn.onclick = () => m.classList.remove('show');
    if (m) {
      m.addEventListener('click', (e) => {
        if (e.target === m) m.classList.remove('show');
      });
    }
    setTimeout(checkHashImport, 400);
  });

  window.ERTV_MATCH = {
    openMatch,
    openFromPlayerMatch,
    renderMatchPage,
    renderProfileMatchRequests,
    openMatchRequestModal,
    fetchMatchRequests,
  };
})();
