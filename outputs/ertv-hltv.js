/* ==========================================================================
   ERTV HLTV PLAYER PROFILE & CYBERSHOKE MATCH STATS CALCULATOR
   Self-contained HLTV 2.0 calculation engine + Supabase-synced persistence
   ========================================================================== */
(() => {
  const CS2_MAPS = [
    'Dust2',
    'Mirage',
    'Inferno',
    'Ancient',
    'Anubis',
    'Nuke',
    'Train',
    'Vertigo',
    'Overpass',
  ];

  const MAP_ALIASES = {
    dust2: 'Dust2',
    de_dust2: 'Dust2',
    'dust 2': 'Dust2',
    d2: 'Dust2',
    mirage: 'Mirage',
    de_mirage: 'Mirage',
    inferno: 'Inferno',
    de_inferno: 'Inferno',
    ancient: 'Ancient',
    de_ancient: 'Ancient',
    anubis: 'Anubis',
    de_anubis: 'Anubis',
    nuke: 'Nuke',
    de_nuke: 'Nuke',
    train: 'Train',
    de_train: 'Train',
    vertigo: 'Vertigo',
    de_vertigo: 'Vertigo',
    overpass: 'Overpass',
    de_overpass: 'Overpass',
  };

  let activePlayerRef = { teamId: null, slot: 0 };
  let calcRows = [];
  let calcTab = 'editor';
  let editingBatchId = null;

  const api = () => window.ERTV;
  const $ = (s) => document.querySelector(s);

  /* ------------------------------------------------------------------------
     1. HLTV 2.0 MATH ENGINE
     ------------------------------------------------------------------------ */
  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function num(v, fallback = 0) {
    if (v === '' || v === null || v === undefined) return fallback;
    const n = Number(String(v).replace(',', '.').replace('%', '').trim());
    return Number.isFinite(n) ? n : fallback;
  }

  /**
   * Computes authentic HLTV 2.0 single-map metrics from CyberShoke stats.
   * Inputs: { kills, deaths, assists, adr, hs, rounds, kast (optional) }
   */
  function computeMapStats(entry) {
    const kills = Math.max(0, num(entry.kills, 0));
    const deaths = Math.max(0, num(entry.deaths, 0));
    const assists = Math.max(0, num(entry.assists, 0));
    const rounds = Math.max(1, num(entry.rounds, 24));
    const adr = Math.max(0, num(entry.adr, 0));
    const hs = clamp(num(entry.hs, 0), 0, 100);

    const kpr = kills / rounds;
    const dpr = deaths / rounds;
    const apr = assists / rounds;

    // Reverse-engineered HLTV 2.0 Impact formula
    const impact = Math.max(0.15, 2.13 * kpr + 0.42 * apr - 0.41);

    // Use explicit KAST if entered, otherwise estimate from survival & K/A round participation
    let kast;
    const hasExplicitKast =
      entry.kast !== '' &&
      entry.kast !== null &&
      entry.kast !== undefined &&
      Number.isFinite(num(entry.kast, NaN)) &&
      num(entry.kast, 0) > 0;

    if (hasExplicitKast) {
      kast = clamp(num(entry.kast, 70), 0, 100);
    } else {
      const surv = Math.max(0, 1 - dpr);
      const kaProb = 1 - Math.exp(-(kpr * 0.72 + apr * 0.85));
      kast = clamp((1 - (1 - surv) * (1 - kaProb) * 0.86) * 100, 38, 97);
    }

    // Standard HLTV 2.0 Rating formula
    const rawRating =
      0.0073 * kast +
      0.3591 * kpr -
      0.5329 * dpr +
      0.2372 * impact +
      0.0032 * adr +
      0.1587;
    const rating = Math.max(0.1, rawRating);
    const kd = deaths > 0 ? kills / deaths : kills;

    return {
      kills,
      deaths,
      assists,
      rounds,
      adr,
      hs,
      kpr,
      dpr,
      apr,
      impact,
      kast,
      rating,
      kd,
      kdDiff: kills - deaths,
      kastEstimated: !hasExplicitKast,
    };
  }

  /**
   * Aggregates all recorded maps for a player into career HLTV stats.
   */
  function aggregatePlayerStats(player) {
    const rawList = Array.isArray(player?.hltvMatches) ? player.hltvMatches : [];
    const matches = rawList
      .map((m) => ({ ...m, calc: computeMapStats(m) }))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    const maps = matches.length;
    if (!maps) {
      return {
        maps: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        totalKills: 0,
        totalDeaths: 0,
        totalAssists: 0,
        totalRounds: 0,
        kdDiff: 0,
        kd: 0,
        avgKills: 0,
        kpr: 0,
        dpr: 0,
        adr: 0,
        hs: 0,
        kast: 0,
        impact: 0,
        rating: 0,
        matches: [],
        byMap: [],
      };
    }

    let totalKills = 0;
    let totalDeaths = 0;
    let totalAssists = 0;
    let totalRounds = 0;
    let weightedAdr = 0;
    let weightedKast = 0;
    let weightedImpact = 0;
    let weightedRating = 0;
    let weightedHsKills = 0;
    let hsSimpleSum = 0;
    let wins = 0;
    let losses = 0;

    const mapGroups = new Map();

    for (const m of matches) {
      const c = m.calc;
      totalKills += c.kills;
      totalDeaths += c.deaths;
      totalAssists += c.assists;
      totalRounds += c.rounds;
      weightedAdr += c.adr * c.rounds;
      weightedKast += c.kast * c.rounds;
      weightedImpact += c.impact * c.rounds;
      weightedRating += c.rating * c.rounds;
      weightedHsKills += (c.hs / 100) * c.kills;
      hsSimpleSum += c.hs;

      if (m.result === 'W') wins++;
      else if (m.result === 'L') losses++;

      const mapName = m.map || 'Unknown';
      if (!mapGroups.has(mapName)) {
        mapGroups.set(mapName, {
          map: mapName,
          played: 0,
          wins: 0,
          rounds: 0,
          wRating: 0,
          wAdr: 0,
          kills: 0,
          deaths: 0,
        });
      }
      const g = mapGroups.get(mapName);
      g.played++;
      if (m.result === 'W') g.wins++;
      g.rounds += c.rounds;
      g.wRating += c.rating * c.rounds;
      g.wAdr += c.adr * c.rounds;
      g.kills += c.kills;
      g.deaths += c.deaths;
    }

    const r = Math.max(1, totalRounds);
    const byMap = [...mapGroups.values()]
      .map((g) => ({
        map: g.map,
        played: g.played,
        winRate: Math.round((g.wins / g.played) * 100),
        rating: g.wRating / Math.max(1, g.rounds),
        adr: g.wAdr / Math.max(1, g.rounds),
        kd: g.deaths > 0 ? g.kills / g.deaths : g.kills,
      }))
      .sort((a, b) => b.played - a.played || b.rating - a.rating);

    return {
      maps,
      wins,
      losses,
      winRate: Math.round((wins / maps) * 100),
      totalKills,
      totalDeaths,
      totalAssists,
      totalRounds,
      kdDiff: totalKills - totalDeaths,
      kd: totalDeaths > 0 ? totalKills / totalDeaths : totalKills,
      avgKills: totalKills / maps,
      kpr: totalKills / r,
      dpr: totalDeaths / r,
      adr: weightedAdr / r,
      hs: totalKills > 0 ? (weightedHsKills / totalKills) * 100 : hsSimpleSum / maps,
      kast: weightedKast / r,
      impact: weightedImpact / r,
      rating: weightedRating / r,
      matches,
      byMap,
    };
  }

  function ratingTier(val, hasMaps = true) {
    if (!hasMaps) return 'is-empty';
    if (val >= 1.12) return 'is-high';
    if (val >= 0.96) return 'is-mid';
    return 'is-low';
  }

  function metricTier(type, val, hasMaps) {
    if (!hasMaps) return { cls: 'is-empty', label: 'НЕТ ДАННЫХ', pct: 0 };
    if (type === 'rating') {
      const pct = clamp(((val - 0.45) / 1.15) * 100, 8, 100);
      if (val >= 1.12) return { cls: 'is-high', label: 'HIGH', pct };
      if (val >= 0.96) return { cls: 'is-mid', label: 'OKAY', pct };
      return { cls: 'is-low', label: 'LOW', pct };
    }
    if (type === 'dpr') {
      // Lower deaths per round is better
      const pct = clamp(((1.05 - val) / 0.65) * 100, 8, 100);
      if (val <= 0.62) return { cls: 'is-high', label: 'HIGH', pct };
      if (val <= 0.72) return { cls: 'is-mid', label: 'OKAY', pct };
      return { cls: 'is-low', label: 'LOW', pct };
    }
    if (type === 'kast') {
      const pct = clamp(((val - 40) / 50) * 100, 8, 100);
      if (val >= 72) return { cls: 'is-high', label: 'HIGH', pct };
      if (val >= 65) return { cls: 'is-mid', label: 'OKAY', pct };
      return { cls: 'is-low', label: 'LOW', pct };
    }
    if (type === 'impact') {
      const pct = clamp(((val - 0.4) / 1.2) * 100, 8, 100);
      if (val >= 1.12) return { cls: 'is-high', label: 'HIGH', pct };
      if (val >= 0.94) return { cls: 'is-mid', label: 'OKAY', pct };
      return { cls: 'is-low', label: 'LOW', pct };
    }
    if (type === 'adr') {
      const pct = clamp(((val - 40) / 70) * 100, 8, 100);
      if (val >= 82) return { cls: 'is-high', label: 'HIGH', pct };
      if (val >= 70) return { cls: 'is-mid', label: 'OKAY', pct };
      return { cls: 'is-low', label: 'LOW', pct };
    }
    // kpr
    const pct = clamp(((val - 0.35) / 0.7) * 100, 8, 100);
    if (val >= 0.75) return { cls: 'is-high', label: 'HIGH', pct };
    if (val >= 0.64) return { cls: 'is-mid', label: 'OKAY', pct };
    return { cls: 'is-low', label: 'LOW', pct };
  }

  function ensurePlayerSlot(team, slot) {
    if (!Array.isArray(team.players)) team.players = [];
    while (team.players.length < 5) {
      team.players.push({ name: '', country: '', role: '', photo: '', badge: '', hltvMatches: [] });
    }
    const raw = team.players[slot];
    if (typeof raw === 'string') {
      team.players[slot] = { name: raw, country: '', role: '', photo: '', badge: '', hltvMatches: [] };
    } else if (!raw || typeof raw !== 'object') {
      team.players[slot] = { name: '', country: '', role: '', photo: '', badge: '', hltvMatches: [] };
    }
    if (!Array.isArray(team.players[slot].hltvMatches)) {
      team.players[slot].hltvMatches = [];
    }
    return team.players[slot];
  }

  /* ------------------------------------------------------------------------
     2. HLTV PLAYER PROFILE RENDERER (#view-roster-player)
     ------------------------------------------------------------------------ */
  function openPlayer(teamId, slot) {
    activePlayerRef = { teamId, slot: Number(slot) || 0 };
    api().setActiveTeam(teamId);
    api().go('roster-player');
  }

  function renderPlayer() {
    const host = $('#rosterPlayerProfile');
    if (!host) return;
    const { read, esc, flag, countryLabel, teamAvatar, go } = api();
    const teams = read('teams');
    const team = teams.find((x) => x.id === activePlayerRef.teamId);
    if (!team) {
      go('teams');
      return;
    }
    const slot = clamp(activePlayerRef.slot, 0, 4);
    const rawP = team.players?.[slot];
    const player =
      typeof rawP === 'string'
        ? { name: rawP, country: '', role: '', photo: '', badge: '', hltvMatches: [] }
        : rawP || { name: '', country: '', role: '', photo: '', badge: '', hltvMatches: [] };

    const stats = aggregatePlayerStats(player);
    const hasMaps = stats.maps > 0;
    const nick = player.name || `Игрок ${slot + 1}`;
    const photoStyle = /^https?:\/\//i.test(player.photo || '')
      ? `background-image:url('${esc(player.photo)}')`
      : '';

    const rTier = ratingTier(stats.rating, hasMaps);
    const rGrade = !hasMaps
      ? 'НЕТ СЫГРАННЫХ КАРТ'
      : stats.rating >= 1.25
        ? 'SUPERSTAR FORM'
        : stats.rating >= 1.12
          ? 'ABOVE AVERAGE'
          : stats.rating >= 0.96
            ? 'SOLID AVERAGE'
            : 'NEEDS IMPACT';

    const mRating = metricTier('rating', stats.rating, hasMaps);
    const mDpr = metricTier('dpr', stats.dpr, hasMaps);
    const mKast = metricTier('kast', stats.kast, hasMaps);
    const mImpact = metricTier('impact', stats.impact, hasMaps);
    const mAdr = metricTier('adr', stats.adr, hasMaps);
    const mKpr = metricTier('kpr', stats.kpr, hasMaps);

    const badgePill =
      player.badge === 'captain'
        ? '<span class="hltv-role-pill is-gold">♛ CAPTAIN</span>'
        : player.badge === 'sniper'
          ? '<span class="hltv-role-pill is-gold">⌖ AWPER</span>'
          : '';
    const rolePill = player.role ? `<span class="hltv-role-pill">${esc(player.role)}</span>` : '';

    const todayStr = new Date().toISOString().slice(0, 10);
    const opponentOptions = teams
      .filter((x) => x.id !== team.id)
      .map((x) => `<option value="${esc(x.name)}">${esc(x.name)}</option>`)
      .join('');

    host.innerHTML = `
      <div class="hltv-topbar">
        <button class="detail-back" type="button" id="hltvBackTeam">← К КОМАНДЕ ${esc(team.name)}</button>
        <div class="hltv-topbar-actions">
          <button class="secondary admin-only" type="button" id="hltvToggleQuick">+ ДОБАВИТЬ КАРТУ ИГРОКУ</button>
          <button class="addbtn admin-only" type="button" id="hltvOpenCalc">⚡ КАЛЬКУЛЯТОР CYBERSHOKE</button>
        </div>
      </div>

      <section class="hltv-hero">
        <div class="hltv-photo-wrap" style="${photoStyle}">
          ${photoStyle ? '' : '<i class="player-silhouette"></i>'}
        </div>
        <div class="hltv-identity">
          <div class="hltv-kicker">
            <span>${flag(player.country)} ${esc(countryLabel(player.country))}</span>
            ${badgePill}
            ${rolePill}
          </div>
          <h1 class="hltv-nick">${esc(nick)}</h1>
          <button type="button" class="hltv-team-chip" id="hltvTeamChip">
            ${teamAvatar(team)}
            <span>${esc(team.name)}</span>
          </button>
          <div class="hltv-meta-strip">
            <span>Карт: <strong>${stats.maps}</strong></span>
            <span>Раундов: <strong>${stats.totalRounds}</strong></span>
            <span>Винрейт: <strong>${hasMaps ? stats.winRate + '%' : '—'}</strong></span>
            <span>AVG: <strong>${hasMaps ? stats.avgKills.toFixed(1) : '—'}</strong></span>
          </div>
        </div>
        <div class="hltv-rating-hero ${rTier}">
          <div class="hltv-rating-label">HLTV RATING 2.0</div>
          <div class="hltv-rating-val">${hasMaps ? stats.rating.toFixed(2) : '—'}</div>
          <div class="hltv-rating-grade">${rGrade}</div>
        </div>
      </section>

      <form id="hltvQuickForm" class="hltv-quick-form admin-only">
        <div class="hltv-section-head" style="margin-bottom:0">
          <h3 class="subhead" style="margin:0" id="hltvQuickTitle">Добавить карту игроку ${esc(nick)}</h3>
          <span class="notice" style="margin:0">Рейтинг 2.0, Impact и KAST считаются автоматически</span>
        </div>
        <input type="hidden" name="editId" value="">
        <div class="hltv-quick-grid">
          <div class="field">
            <label>Дата</label>
            <input type="date" name="date" value="${todayStr}" required>
          </div>
          <div class="field">
            <label>Соперник</label>
            <input name="opponent" list="hltvOppList" placeholder="Название команды" required>
            <datalist id="hltvOppList">${opponentOptions}</datalist>
          </div>
          <div class="field">
            <label>Карта</label>
            <select name="map">${CS2_MAPS.map((m) => `<option value="${m}">${m}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label>Счёт (Наши : Соперник)</label>
            <div class="cscalc-score-pair">
              <input type="number" name="teamScore" min="0" max="60" value="13" required>
              <span>:</span>
              <input type="number" name="oppScore" min="0" max="60" value="9" required>
            </div>
          </div>
          <div class="field">
            <label>Kills (K)</label>
            <input type="number" name="kills" min="0" max="120" value="18" required>
          </div>
          <div class="field">
            <label>Deaths (D)</label>
            <input type="number" name="deaths" min="0" max="120" value="14" required>
          </div>
          <div class="field">
            <label>Assists (A)</label>
            <input type="number" name="assists" min="0" max="80" value="4" required>
          </div>
          <div class="field">
            <label>ADR</label>
            <input type="number" name="adr" min="0" max="300" step="0.1" value="84.5" required>
          </div>
          <div class="field">
            <label>HS %</label>
            <input type="number" name="hs" min="0" max="100" step="0.1" value="52" required>
          </div>
          <div class="field">
            <label>KAST % (пусто = авто)</label>
            <input type="number" name="kast" min="0" max="100" step="0.1" placeholder="Авто">
          </div>
          <div class="field">
            <label>Турнир (необязательно)</label>
            <input name="event" maxlength="40" placeholder="ERTV Season">
          </div>
          <div class="field">
            <label>Ссылка CyberShoke</label>
            <input name="sourceUrl" maxlength="300" placeholder="https://cybershoke.net/...">
          </div>
        </div>
        <div class="hltv-live-preview" id="hltvQuickPreview"></div>
        <div class="form-actions" style="margin-top:14px">
          <button type="button" class="cancel" id="hltvQuickCancel">Отмена</button>
          <button type="submit" class="addbtn">СОХРАНИТЬ КАРТУ</button>
        </div>
      </form>

      <div class="hltv-metrics-grid">
        ${renderMetricCard('Rating 2.0', hasMaps ? stats.rating.toFixed(2) : '—', mRating, 'Общий индекс HLTV')}
        ${renderMetricCard('DPR', hasMaps ? stats.dpr.toFixed(2) : '—', mDpr, 'Смертей за раунд')}
        ${renderMetricCard('KAST', hasMaps ? stats.kast.toFixed(1) + '%' : '—', mKast, 'Полезные раунды')}
        ${renderMetricCard('Impact', hasMaps ? stats.impact.toFixed(2) : '—', mImpact, 'Влияние на раунды')}
        ${renderMetricCard('ADR', hasMaps ? stats.adr.toFixed(1) : '—', mAdr, 'Урон за раунд')}
        ${renderMetricCard('KPR', hasMaps ? stats.kpr.toFixed(2) : '—', mKpr, 'Убийств за раунд')}
      </div>

      <div class="hltv-career-grid">
        <div class="hltv-career-item">
          <span>AVG (Киллов / карта)</span>
          <b>${hasMaps ? stats.avgKills.toFixed(1) : '—'}</b>
        </div>
        <div class="hltv-career-item">
          <span>K/D Ratio</span>
          <b class="${hasMaps ? (stats.kd >= 1 ? 'pos' : 'neg') : ''}">${hasMaps ? stats.kd.toFixed(2) : '—'}</b>
        </div>
        <div class="hltv-career-item">
          <span>K-D Diff</span>
          <b class="${hasMaps ? (stats.kdDiff >= 0 ? 'pos' : 'neg') : ''}">${hasMaps ? (stats.kdDiff > 0 ? '+' : '') + stats.kdDiff : '—'}</b>
        </div>
        <div class="hltv-career-item">
          <span>Headshots %</span>
          <b>${hasMaps ? stats.hs.toFixed(1) + '%' : '—'}</b>
        </div>
        <div class="hltv-career-item">
          <span>K / D / A</span>
          <b>${hasMaps ? `${stats.totalKills} / ${stats.totalDeaths} / ${stats.totalAssists}` : '—'}</b>
        </div>
        <div class="hltv-career-item">
          <span>W - L (Winrate)</span>
          <b>${hasMaps ? `${stats.wins}-${stats.losses} (${stats.winRate}%)` : '—'}</b>
        </div>
      </div>

      ${
        stats.byMap.length
          ? `<div class="hltv-section">
              <div class="hltv-section-head">
                <h3 class="subhead" style="margin:0">Статистика по картам</h3>
              </div>
              <div class="hltv-maps-grid">
                ${stats.byMap
                  .map((m) => {
                    const t = ratingTier(m.rating, true);
                    return `<div class="hltv-map-card">
                      <div class="hltv-map-top">
                        <span class="hltv-map-name">${esc(m.map)}</span>
                        <span class="hltv-map-rating ${t}">${m.rating.toFixed(2)}</span>
                      </div>
                      <div class="hltv-map-stats">
                        <span>Карт: ${m.played} · WR ${m.winRate}%</span>
                        <span>ADR ${m.adr.toFixed(1)}</span>
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <div class="hltv-section">
        <div class="hltv-section-head">
          <h3 class="subhead" style="margin:0">История матчей игрока (CyberShoke / ERTV)</h3>
        </div>
        ${
          stats.matches.length
            ? `<div class="hltv-table-wrap">
                <table class="hltv-table">
                  <thead>
                    <tr>
                      <th>Дата</th>
                      <th>Соперник</th>
                      <th>Карта</th>
                      <th>Счёт</th>
                      <th>K - D - A</th>
                      <th>+/-</th>
                      <th>ADR</th>
                      <th>HS%</th>
                      <th>KAST</th>
                      <th>Rating 2.0</th>
                      <th>Источник</th>
                      <th class="admin-only">Правка</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${stats.matches
                      .map((m) => {
                        const c = m.calc;
                        const t = ratingTier(c.rating, true);
                        const resCls = m.result === 'W' ? 'win' : m.result === 'L' ? 'loss' : 'draw';
                        const diffStr = (c.kdDiff > 0 ? '+' : '') + c.kdDiff;
                        const diffColor = c.kdDiff > 0 ? '#4ade80' : c.kdDiff < 0 ? '#f87171' : '#b7d2f2';
                        const validUrl = /^https?:\/\//i.test(m.sourceUrl || '');
                        return `<tr class="is-clickable" data-open-pmatch-room="${esc(m.id)}" title="Открыть страницу матча и полную статистику">
                          <td class="hltv-mono">${esc(m.date || '—')}</td>
                          <td><b>${esc(m.opponent || 'Соперник')}</b>${m.event ? `<div style="font-size:11px;color:#82a0c8">${esc(m.event)}</div>` : ''}</td>
                          <td><span class="hltv-map-badge">${esc(m.map || 'CS2')}</span></td>
                          <td><span class="hltv-score-pill ${resCls}">${esc(m.result || '—')} · ${esc(m.score || `${c.rounds}r`)}</span></td>
                          <td class="hltv-mono">${c.kills} - ${c.deaths} - ${c.assists}</td>
                          <td class="hltv-mono" style="color:${diffColor};font-weight:700">${diffStr}</td>
                          <td class="hltv-mono">${c.adr.toFixed(1)}</td>
                          <td class="hltv-mono">${c.hs.toFixed(0)}%</td>
                          <td class="hltv-mono">${c.kast.toFixed(0)}%</td>
                          <td><span class="hltv-map-rating ${t}">${c.rating.toFixed(2)}</span></td>
                          <td>${validUrl ? `<a class="hltv-cs-link" href="${esc(m.sourceUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">CyberShoke ↗</a>` : '<span style="color:#ffd970;font-size:11.5px;font-family:var(--mono)">Матч ↗</span>'}</td>
                          <td class="admin-only" onclick="event.stopPropagation()">
                            <span class="hltv-row-actions">
                              <button type="button" class="hltv-mini-btn" data-edit-pmatch="${esc(m.id)}">✎</button>
                              <button type="button" class="hltv-mini-btn danger" data-del-pmatch="${esc(m.id)}">×</button>
                            </span>
                          </td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : `<div class="hltv-empty-box">
                <b>Статистика матчей пока не загружена</b>
                В режиме редактирования нажми «Калькулятор CyberShoke», вставь таблицу матча — и рейтинг 2.0, AVG, ADR, KAST и история карт появятся автоматически.
              </div>`
        }
      </div>
    `;

    // Bind navigation
    $('#hltvBackTeam').onclick = () => {
      api().setActiveTeam(team.id);
      api().go('team');
    };
    $('#hltvTeamChip').onclick = () => {
      api().setActiveTeam(team.id);
      api().go('team');
    };

    // Bind admin actions
    const openCalcBtn = $('#hltvOpenCalc');
    if (openCalcBtn) {
      openCalcBtn.onclick = () => openCalculator({ teamAId: team.id });
    }

    const quickForm = $('#hltvQuickForm');
    const toggleQuick = $('#hltvToggleQuick');
    const quickCancel = $('#hltvQuickCancel');
    const updateQuickPreview = () => {
      if (!quickForm) return;
      const fd = new FormData(quickForm);
      const ts = Math.max(0, num(fd.get('teamScore'), 13));
      const os = Math.max(0, num(fd.get('oppScore'), 9));
      const rounds = Math.max(1, ts + os);
      const c = computeMapStats({
        kills: fd.get('kills'),
        deaths: fd.get('deaths'),
        assists: fd.get('assists'),
        adr: fd.get('adr'),
        hs: fd.get('hs'),
        kast: fd.get('kast'),
        rounds,
      });
      const prev = $('#hltvQuickPreview');
      if (prev) {
        prev.innerHTML = `
          <span>Раундов: <strong>${rounds}</strong> · K/D: <strong>${c.kd.toFixed(2)}</strong></span>
          <span>KAST: <strong>${c.kast.toFixed(1)}%</strong>${c.kastEstimated ? ' (авто)' : ''} · Impact: <strong>${c.impact.toFixed(2)}</strong></span>
          <span>Итоговый HLTV Rating 2.0: <strong style="font-size:15px">${c.rating.toFixed(2)}</strong></span>
        `;
      }
    };

    if (toggleQuick && quickForm) {
      toggleQuick.onclick = () => {
        quickForm.querySelector('[name="editId"]').value = '';
        $('#hltvQuickTitle').textContent = `Добавить карту игроку ${nick}`;
        quickForm.classList.toggle('open');
        updateQuickPreview();
      };
      quickCancel.onclick = () => quickForm.classList.remove('open');
      quickForm.addEventListener('input', updateQuickPreview);
      quickForm.onsubmit = (e) => {
        e.preventDefault();
        const fd = new FormData(quickForm);
        const ts = Math.max(0, num(fd.get('teamScore'), 13));
        const os = Math.max(0, num(fd.get('oppScore'), 9));
        const rounds = Math.max(1, ts + os);
        const editId = String(fd.get('editId') || '').trim();
        const entry = {
          id: editId || api().id(),
          batchId: editId ? undefined : '',
          date: String(fd.get('date') || todayStr),
          opponent: String(fd.get('opponent') || '').trim() || 'Соперник',
          map: String(fd.get('map') || 'Dust2'),
          score: `${ts}:${os}`,
          result: ts > os ? 'W' : ts < os ? 'L' : 'D',
          rounds,
          kills: Math.max(0, num(fd.get('kills'), 0)),
          deaths: Math.max(0, num(fd.get('deaths'), 0)),
          assists: Math.max(0, num(fd.get('assists'), 0)),
          adr: Math.max(0, num(fd.get('adr'), 0)),
          hs: clamp(num(fd.get('hs'), 0), 0, 100),
          kast: String(fd.get('kast') || '').trim() === '' ? '' : clamp(num(fd.get('kast'), 0), 0, 100),
          event: String(fd.get('event') || '').trim(),
          sourceUrl: String(fd.get('sourceUrl') || '').trim(),
        };

        const allTeams = api().read('teams');
        const targetTeam = allTeams.find((x) => x.id === team.id);
        if (!targetTeam) return;
        const pSlot = ensurePlayerSlot(targetTeam, slot);
        if (editId) {
          const idx = pSlot.hltvMatches.findIndex((x) => x.id === editId);
          if (idx >= 0) {
            entry.batchId = pSlot.hltvMatches[idx].batchId || '';
            pSlot.hltvMatches[idx] = entry;
          } else {
            pSlot.hltvMatches.push(entry);
          }
        } else {
          pSlot.hltvMatches.push(entry);
        }
        api().save('teams', allTeams);
        api().render();
        renderPlayer();
        api().toast(editId ? 'Карта игрока обновлена' : 'Карта добавлена в профиль HLTV');
      };
    }

    host.querySelectorAll('[data-open-pmatch-room]').forEach((row) => {
      row.onclick = () => {
        const mid = row.dataset.openPmatchRoom;
        const entry = (player.hltvMatches || []).find((x) => x.id === mid);
        if (entry && window.ERTV_MATCH) {
          window.ERTV_MATCH.openFromPlayerMatch(entry, team.id);
        }
      };
    });

    // Bind row edit / delete buttons
    host.querySelectorAll('[data-edit-pmatch]').forEach((btn) => {
      btn.onclick = () => {
        const mid = btn.dataset.editPmatch;
        const existing = (player.hltvMatches || []).find((x) => x.id === mid);
        if (!existing || !quickForm) return;
        const [ts, os] = String(existing.score || '13:9').split(/[:\-]/);
        quickForm.querySelector('[name="editId"]').value = existing.id;
        quickForm.querySelector('[name="date"]').value = existing.date || todayStr;
        quickForm.querySelector('[name="opponent"]').value = existing.opponent || '';
        quickForm.querySelector('[name="map"]').value = CS2_MAPS.includes(existing.map) ? existing.map : 'Dust2';
        quickForm.querySelector('[name="teamScore"]').value = num(ts, 13);
        quickForm.querySelector('[name="oppScore"]').value = num(os, 9);
        quickForm.querySelector('[name="kills"]').value = existing.kills ?? 0;
        quickForm.querySelector('[name="deaths"]').value = existing.deaths ?? 0;
        quickForm.querySelector('[name="assists"]').value = existing.assists ?? 0;
        quickForm.querySelector('[name="adr"]').value = existing.adr ?? 0;
        quickForm.querySelector('[name="hs"]').value = existing.hs ?? 0;
        quickForm.querySelector('[name="kast"]').value = existing.kast ?? '';
        quickForm.querySelector('[name="event"]').value = existing.event || '';
        quickForm.querySelector('[name="sourceUrl"]').value = existing.sourceUrl || '';
        $('#hltvQuickTitle').textContent = `Редактирование карты (${existing.map || 'CS2'})`;
        quickForm.classList.add('open');
        updateQuickPreview();
        quickForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
    });

    host.querySelectorAll('[data-del-pmatch]').forEach((btn) => {
      btn.onclick = () => {
        const mid = btn.dataset.delPmatch;
        const allTeams = api().read('teams');
        const targetTeam = allTeams.find((x) => x.id === team.id);
        if (!targetTeam) return;
        const pSlot = ensurePlayerSlot(targetTeam, slot);
        pSlot.hltvMatches = pSlot.hltvMatches.filter((x) => x.id !== mid);
        api().save('teams', allTeams);
        api().render();
        renderPlayer();
        api().toast('Запись карты удалена');
      };
    });
  }

  function renderMetricCard(name, displayVal, tier, desc) {
    return `
      <div class="hltv-metric-card">
        <div class="hltv-metric-head">
          <span class="hltv-metric-name">${name}</span>
          <span class="hltv-metric-tag ${tier.cls}">${tier.label}</span>
        </div>
        <div class="hltv-metric-num">${displayVal}</div>
        <div class="hltv-metric-bar"><i class="${tier.cls}" style="width:${tier.pct.toFixed(0)}%"></i></div>
        <div class="hltv-metric-desc">${desc}</div>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     3. CYBERSHOKE SMART PASTE PARSER
     ------------------------------------------------------------------------ */
  function getAllRosterPlayers() {
    const teams = api().read('teams');
    const out = [];
    for (const t of teams) {
      for (let i = 0; i < 5; i++) {
        const p = t.players?.[i];
        const name = typeof p === 'string' ? p : p?.name || '';
        if (name.trim()) {
          out.push({
            key: `${t.id}:${i}`,
            teamId: t.id,
            teamName: t.name,
            slot: i,
            name: name.trim(),
            norm: name.trim().toLowerCase().replace(/[^a-zа-яё0-9]/gi, ''),
          });
        }
      }
    }
    return out;
  }

  function matchPlayerKey(rawNick, allPlayers, preferredTeamIds = []) {
    const clean = String(rawNick || '').trim();
    if (!clean) return '';
    const norm = clean.toLowerCase().replace(/[^a-zа-яё0-9]/gi, '');
    if (!norm) return '';

    const pool = preferredTeamIds.length
      ? [
          ...allPlayers.filter((p) => preferredTeamIds.includes(p.teamId)),
          ...allPlayers.filter((p) => !preferredTeamIds.includes(p.teamId)),
        ]
      : allPlayers;

    // 1. Exact normalized match
    let hit = pool.find((p) => p.norm === norm);
    if (hit) return hit.key;
    // 2. Substring match (e.g., team tag + nick like "ERTV | s1mple")
    hit = pool.find((p) => p.norm.length >= 3 && (norm.includes(p.norm) || p.norm.includes(norm)));
    return hit ? hit.key : '';
  }

  /**
   * Parses raw scoreboard text copied from CyberShoke (`Статистика` tab OR `Матч` tab),
   * CS2, or FACEIT. Tested directly against live CyberShoke match pages.
   */
  function parseCyberShokeText(rawText, colOrder = 'auto') {
    const text = String(rawText || '').replace(/\r/g, '');
    const result = {
      map: '',
      scoreA: null,
      scoreB: null,
      roundsOverride: null,
      detectedMaps: [],
      rows: [],
    };

    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    // 1. Detect CyberShoke map cards: e.g. "de_inferno" followed by "161251:59" (16:12, 51:59)
    const mapLookup = (s) => {
      const low = String(s || '').toLowerCase().trim();
      for (const [alias, canonical] of Object.entries(MAP_ALIASES)) {
        if (low === alias || new RegExp(`\\b${alias.replace(' ', '\\s+')}\\b`, 'i').test(low)) {
          return canonical;
        }
      }
      return '';
    };

    for (let i = 0; i < lines.length; i++) {
      const canonical = mapLookup(lines[i]);
      if (!canonical) continue;
      if (!result.map) result.map = canonical;
      const next = lines[i + 1] || '';
      // CyberShoke glued map score + duration: "161251:59" or "130341:01" or "101338:24"
      const glued = next.match(/^(\d{2})(\d{2})\d{1,2}:\d{2}$/);
      if (glued) {
        result.detectedMaps.push({
          map: canonical,
          scoreA: Number(glued[1]),
          scoreB: Number(glued[2]),
        });
        continue;
      }
      const normalScore = next.match(/^(\d{1,2})\s*[:\-–]\s*(\d{1,2})$/);
      if (normalScore) {
        result.detectedMaps.push({
          map: canonical,
          scoreA: Number(normalScore[1]),
          scoreB: Number(normalScore[2]),
        });
      }
    }

    // Check round timeline bar from CyberShoke `Статистика` tab ("1234567891011...28")
    let timelineRounds = 0;
    const timelineLine = lines.find((l) => /^12345678910\d+$/.test(l));
    if (timelineLine) {
      const lastTwo = Number(timelineLine.slice(-2));
      if (lastTwo >= 12 && lastTwo <= 60) timelineRounds = lastTwo;
    }

    // Pick best map & score from detected map cards
    if (result.detectedMaps.length) {
      let chosen = result.detectedMaps[0];
      if (timelineRounds) {
        const exact = result.detectedMaps.find((m) => m.scoreA + m.scoreB === timelineRounds);
        if (exact) chosen = exact;
      }
      result.map = chosen.map;
      result.scoreA = chosen.scoreA;
      result.scoreB = chosen.scoreB;
    } else {
      // Fallback: regular score like 13:9, 16:12
      for (const l of lines) {
        const sm = l.match(/\b(\d{1,2})\s*[:\-–]\s*(\d{1,2})\b/);
        if (sm) {
          const a = Number(sm[1]);
          const b = Number(sm[2]);
          if (a <= 35 && b <= 35 && a + b >= 8) {
            result.scoreA = a;
            result.scoreB = b;
            break;
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // PASS A: Exact CyberShoke `Статистика` Tab Parser
    // Format:
    //   team_CCHIMERA / AVG ELO: 1819 / Рейтинг \t K \t D \t A \t ADR \t KAST \t HS% \t Влияние
    //   -UZBEKISTAN-MVP
    //   1.78 \t 33 \t 15 \t 8 \t 111 \t 82% \t 39% \t 33%
    // -----------------------------------------------------------------------
    const statsRowRe = /^(\d+[.,]\d{1,2})\t(\d{1,3})\t(\d{1,3})\t(\d{1,3})\t(\d{1,3}(?:[.,]\d+)?)\t(\d{1,3})%\t(\d{1,3})%(?:\t(\d{1,3})%)?$/;
    let side = 'A';
    let teamHeaderCount = 0;
    const passARows = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^AVG\s*ELO:/i.test(line) || /^(?:Рейтинг|Rating)\tK\tD\tA/i.test(line)) {
        if (/^AVG\s*ELO:/i.test(line)) {
          teamHeaderCount++;
          if (teamHeaderCount >= 2) side = 'B';
        } else if (passARows.length > 0) {
          side = 'B';
        }
        continue;
      }
      if (/^12345678910\d+$/.test(line) && passARows.length > 0) {
        side = 'B';
        continue;
      }

      const m = line.match(statsRowRe);
      if (m && i > 0) {
        let nick = lines[i - 1].trim();
        if (nick.length > 3 && /MVP$/i.test(nick)) {
          nick = nick.replace(/MVP$/i, '').trim();
        }
        if (nick && !/^(?:Рейтинг|Rating|AVG\s*ELO)/i.test(nick)) {
          passARows.push({
            side,
            rawNick: nick,
            kills: clamp(Math.round(num(m[2], 0)), 0, 150),
            deaths: clamp(Math.round(num(m[3], 0)), 0, 150),
            assists: clamp(Math.round(num(m[4], 0)), 0, 100),
            adr: Math.round(num(m[5], 0) * 10) / 10,
            kast: Math.round(clamp(num(m[6], 0), 0, 100)),
            hs: Math.round(clamp(num(m[7], 0), 0, 100)),
          });
        }
      }
    }

    if (passARows.length >= 2) {
      result.rows = passARows;
      if (timelineRounds) result.roundsOverride = timelineRounds;
      return result;
    }

    // -----------------------------------------------------------------------
    // PASS B: Exact CyberShoke `Матч` Tab Parser (Landing View)
    // Format:
    //   CCHIMERA
    //   0.89
    //   36/45/13K/D/A
    //   26%HS
    //   0.82KD
    //   58ADR
    //   72%KAST
    // -----------------------------------------------------------------------
    const kdaLabelRe = /^(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*K\/D\/A$/i;
    side = 'A';
    teamHeaderCount = 0;
    const passBRows = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^AVG\s*ELO:/i.test(line)) {
        teamHeaderCount++;
        if (teamHeaderCount >= 2) side = 'B';
        continue;
      }
      if (/^(?:Хайлайт матча|Match highlight)/i.test(line) && passBRows.length > 0) {
        side = 'B';
        continue;
      }

      const km = line.match(kdaLabelRe);
      if (!km) continue;

      // Find nickname above K/D/A (skipping rating badge like "0.89")
      let nick = '';
      for (let back = 1; back <= 3 && i - back >= 0; back++) {
        const cand = lines[i - back].trim();
        if (!cand) continue;
        if (/^\d+[.,]\d{1,2}$/.test(cand)) continue; // rating badge
        if (/^(?:AVG\s*ELO|Матч|Статистика|K\/D\/A|HS|KD|ADR|KAST)/i.test(cand)) break;
        nick = cand.replace(/MVP$/i, '').trim() || cand;
        break;
      }
      if (!nick || /^Bot\s+/i.test(nick)) continue;

      let hs = 0;
      let adr = 0;
      let kast = '';
      for (let fwd = 1; fwd <= 6 && i + fwd < lines.length; fwd++) {
        const fl = lines[i + fwd];
        if (kdaLabelRe.test(fl) || /^AVG\s*ELO:/i.test(fl)) break;
        const mHs = fl.match(/^(\d+(?:[.,]\d+)?)%\s*HS$/i);
        if (mHs) { hs = num(mHs[1], 0); continue; }
        const mAdr = fl.match(/^(\d+(?:[.,]\d+)?)\s*ADR$/i);
        if (mAdr) { adr = num(mAdr[1], 0); continue; }
        const mKast = fl.match(/^(\d+(?:[.,]\d+)?)%\s*KAST$/i);
        if (mKast) { kast = Math.round(clamp(num(mKast[1], 0), 0, 100)); continue; }
      }

      passBRows.push({
        side,
        rawNick: nick,
        kills: clamp(Number(km[1]), 0, 200),
        deaths: clamp(Number(km[2]), 0, 200),
        assists: clamp(Number(km[3]), 0, 120),
        adr: Math.round(adr * 10) / 10,
        hs: Math.round(clamp(hs, 0, 100)),
        kast,
      });
    }

    if (passBRows.length >= 2) {
      result.rows = passBRows;
      // On `Матч` tab for a multi-map BO3, kills/deaths are summed across all maps!
      if (result.detectedMaps.length > 1) {
        const totalRounds = result.detectedMaps.reduce((s, m) => s + m.scoreA + m.scoreB, 0);
        const seriesLine = lines.find((l) => /^\d\s*:\s*\d$/.test(l));
        if (seriesLine) {
          const [sa, sb] = seriesLine.split(':').map((x) => Number(x.trim()));
          result.scoreA = sa;
          result.scoreB = sb;
        }
        result.roundsOverride = totalRounds;
        result.map = result.detectedMaps.map((m) => m.map).join(' / ');
      }
      return result;
    }

    // -----------------------------------------------------------------------
    // PASS C: Generic single-line / FACEIT / CS2 scoreboard fallback
    // -----------------------------------------------------------------------
    let order = colOrder;
    const headerLine = lines.find((l) => /\bK\b/i.test(l) && /\bD\b/i.test(l) && /\bA\b/i.test(l));
    if (headerLine && colOrder === 'auto') {
      const idxA = headerLine.search(/\bA\b/i);
      const idxD = headerLine.search(/\bD\b/i);
      order = idxA >= 0 && idxD >= 0 && idxA < idxD ? 'kad' : 'kda';
    } else if (order === 'auto') {
      order = 'kda';
    }

    const isHeaderOrNoise = (l) =>
      /^(игрок|player|nickname|ник|team|команда|k\s+d\s+a|k\s+a\s+d|score|сч[её]т|карта|map|cybershoke|рейтинг|avg\s*elo)/i.test(l);

    const extractFromTokens = (nick, nums, pctTokens) => {
      if (!nick || nums.length < 2) return null;
      const cleanNick = nick.replace(/^#?\d+[.)\s]+/, '').trim();
      if (!cleanNick || /^\d+$/.test(cleanNick)) return null;

      let kills = 0, deaths = 0, assists = 0, adr = 0, hs = 0, kast = '';
      if (order === 'kad' && nums.length >= 3) {
        kills = Math.round(nums[0]);
        assists = Math.round(nums[1]);
        deaths = Math.round(nums[2]);
      } else if (nums.length >= 3) {
        kills = Math.round(nums[0]);
        deaths = Math.round(nums[1]);
        assists = Math.round(nums[2]);
      } else {
        kills = Math.round(nums[0]);
        deaths = Math.round(nums[1]);
      }

      const rest = nums.slice(3);
      if (pctTokens.length) {
        hs = clamp(pctTokens[0], 0, 100);
        if (pctTokens.length >= 2) kast = clamp(pctTokens[1], 0, 100);
      }

      for (const val of rest) {
        const abs = Math.abs(val);
        if (adr === 0 && val >= 20 && val <= 220) {
          if (pctTokens.length && Math.abs(val - pctTokens[0]) < 0.01 && rest.filter((x) => x >= 20 && x <= 220).length > 1) {
            continue;
          }
          adr = val;
        } else if (hs === 0 && abs >= 0 && abs <= 100 && adr > 0 && val >= 0) {
          hs = val;
        }
      }

      if (adr === 0 && (kills > 0 || deaths > 0)) {
        const rEst = Math.max(12, (result.scoreA || 13) + (result.scoreB || 9));
        adr = Math.round(((kills * 102 + assists * 38) / rEst) * 10) / 10;
      }

      return {
        rawNick: cleanNick,
        kills: clamp(kills, 0, 200),
        deaths: clamp(deaths, 0, 200),
        assists: clamp(assists, 0, 120),
        adr: Math.round(adr * 10) / 10,
        hs: Math.round(clamp(hs, 0, 100)),
        kast,
      };
    };

    for (const line of lines) {
      if (isHeaderOrNoise(line)) continue;
      const slashMatch = line.match(/^(.+?)\s+(\d{1,3})\s*\/\s*(\d{1,3})(?:\s*\/\s*(\d{1,3}))?(.*)$/);
      if (slashMatch) {
        const nick = slashMatch[1].trim();
        const n1 = Number(slashMatch[2]);
        const n2 = Number(slashMatch[3]);
        const n3 = slashMatch[4] !== undefined ? Number(slashMatch[4]) : 0;
        const tail = slashMatch[5] || '';
        const pcts = [...tail.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((m) => num(m[1], 0));
        const tailNums = [...tail.matchAll(/[+-]?\d+(?:[.,]\d+)?/g)].map((m) => num(m[0], 0));
        const parsed = extractFromTokens(nick, [n1, n2, n3, ...tailNums], pcts);
        if (parsed) { result.rows.push(parsed); continue; }
      }

      const parts = line.includes('\t')
        ? line.split('\t').map((s) => s.trim()).filter(Boolean)
        : line.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);

      let nickPart = '';
      let statTokens = [];
      if (parts.length >= 3) {
        const firstNumIdx = parts.findIndex((p, idx) => idx > 0 && /^[+-]?\d+(?:[.,]\d+)?%?$/.test(p));
        if (firstNumIdx > 0) {
          nickPart = parts.slice(0, firstNumIdx).join(' ');
          statTokens = parts.slice(firstNumIdx);
        }
      } else {
        const tokens = line.split(/\s+/);
        let firstStat = tokens.length;
        for (let i = tokens.length - 1; i >= 1; i--) {
          if (/^[+-]?\d+(?:[.,]\d+)?%?$/.test(tokens[i])) firstStat = i;
          else break;
        }
        if (tokens.length - firstStat >= 2) {
          nickPart = tokens.slice(0, firstStat).join(' ');
          statTokens = tokens.slice(firstStat);
        }
      }

      if (nickPart && statTokens.length >= 2) {
        const pcts = statTokens.filter((t) => t.endsWith('%')).map((t) => num(t, 0));
        const nums = statTokens.filter((t) => !/^[+-]\d+$/.test(t)).map((t) => num(t, 0));
        const parsed = extractFromTokens(nickPart, nums, pcts);
        if (parsed) result.rows.push(parsed);
      }
    }

    return result;
  }

  /* ------------------------------------------------------------------------
     4. CYBERSHOKE MATCH STATS CALCULATOR MODAL (#csCalcModal)
     ------------------------------------------------------------------------ */
  function openCalculator(opts = {}) {
    if (!api().isAdmin()) {
      api().toast('Калькулятор доступен в режиме редактирования владельца');
      return;
    }
    const modal = $('#csCalcModal');
    if (!modal) return;
    calcTab = 'editor';
    editingBatchId = opts.batchId || null;
    renderCalcModal(opts);
    modal.classList.add('show');
  }

  function closeCalculator() {
    $('#csCalcModal')?.classList.remove('show');
  }

  function buildDefaultRowsFromTeams(teamAId, teamBId) {
    const teams = api().read('teams');
    const rows = [];
    const addTeam = (tid, side) => {
      const t = teams.find((x) => x.id === tid);
      if (!t) return;
      for (let i = 0; i < 5; i++) {
        const p = t.players?.[i];
        const name = typeof p === 'string' ? p : p?.name || '';
        rows.push({
          side,
          playerKey: `${t.id}:${i}`,
          rawNick: name || `Игрок ${i + 1}`,
          kills: 0,
          deaths: 0,
          assists: 0,
          adr: 0,
          hs: 0,
          kast: '',
        });
      }
    };
    if (teamAId) addTeam(teamAId, 'A');
    if (teamBId && teamBId !== teamAId) addTeam(teamBId, 'B');
    if (!rows.length) {
      rows.push({ side: 'A', playerKey: '', rawNick: '', kills: 0, deaths: 0, assists: 0, adr: 0, hs: 0, kast: '' });
    }
    return rows;
  }

  function getImportedBatches() {
    const teams = api().read('teams');
    const map = new Map();
    for (const t of teams) {
      for (let i = 0; i < 5; i++) {
        const p = t.players?.[i];
        const list = Array.isArray(p?.hltvMatches) ? p.hltvMatches : [];
        for (const m of list) {
          const bid = m.batchId || `single:${m.id}`;
          if (!map.has(bid)) {
            map.set(bid, {
              batchId: bid,
              isBatch: !!m.batchId,
              date: m.date || '',
              map: m.map || 'CS2',
              event: m.event || '',
              sourceUrl: m.sourceUrl || '',
              teamAId: m.teamAId || t.id,
              teamBId: m.teamBId || '',
              teamAName: m.teamAName || t.name,
              teamBName: m.teamBName || m.opponent || 'Соперник',
              scoreA: m.scoreA ?? num(String(m.score || '13:9').split(':')[0], 13),
              scoreB: m.scoreB ?? num(String(m.score || '13:9').split(':')[1], 9),
              entries: [],
            });
          }
          map.get(bid).entries.push({
            teamId: t.id,
            slot: i,
            playerKey: `${t.id}:${i}`,
            playerName: p?.name || `Игрок ${i + 1}`,
            side: m.side || (m.teamBId && t.id === m.teamBId ? 'B' : 'A'),
            match: m,
          });
        }
      }
    }
    return [...map.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }

  function renderCalcModal(opts = {}) {
    const box = $('#csCalcContent');
    if (!box) return;
    const { read, esc } = api();
    const teams = read('teams');
    const todayStr = new Date().toISOString().slice(0, 10);

    const teamAId = opts.teamAId ?? teams[0]?.id ?? '';
    const teamBId = opts.teamBId ?? teams.find((x) => x.id !== teamAId)?.id ?? '';
    const initMap = opts.map || 'Dust2';
    const initScoreA = opts.scoreA ?? 13;
    const initScoreB = opts.scoreB ?? 9;
    const initDate = opts.date || todayStr;
    const initEvent = opts.event || '';
    const initUrl = opts.sourceUrl || '';

    if (opts.rows) {
      calcRows = opts.rows;
    } else if (!opts.keepRows) {
      calcRows = buildDefaultRowsFromTeams(teamAId, teamBId);
    }

    const batches = getImportedBatches();

    box.innerHTML = `
      <div class="cscalc-head">
        <div>
          <div class="eyebrow">ERTV · HLTV 2.0 ENGINE</div>
          <h2>Калькулятор статистики CyberShoke</h2>
          <p>Вставь таблицу матча с CyberShoke или заполни вручную — калькулятор сам посчитает Rating 2.0, KAST, Impact, AVG и запишет в профили игроков.</p>
        </div>
      </div>

      <div class="cscalc-tabs">
        <button type="button" class="cscalc-tab ${calcTab === 'editor' ? 'active' : ''}" data-ctab="editor">${editingBatchId ? '✎ Редактирование матча' : '+ Новый матч'}</button>
        <button type="button" class="cscalc-tab ${calcTab === 'history' ? 'active' : ''}" data-ctab="history">История матчей (${batches.length})</button>
      </div>

      <div id="csCalcEditorPane" ${calcTab !== 'editor' ? 'hidden' : ''}>
        <div class="cscalc-meta-grid">
          <div class="field">
            <label>Команда A (свои)</label>
            <select id="csTeamA">
              <option value="">— Выбрать команду —</option>
              ${teams.map((t) => `<option value="${esc(t.id)}" ${t.id === teamAId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Команда B (соперник)</label>
            <select id="csTeamB">
              <option value="">— Внешний соперник —</option>
              ${teams.map((t) => `<option value="${esc(t.id)}" ${t.id === teamBId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Карта</label>
            <select id="csMap">
              ${CS2_MAPS.map((m) => `<option value="${m}" ${m === initMap ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Счёт карты (A : B)</label>
            <div class="cscalc-score-pair">
              <input type="number" id="csScoreA" min="0" max="60" value="${initScoreA}">
              <span>:</span>
              <input type="number" id="csScoreB" min="0" max="60" value="${initScoreB}">
            </div>
          </div>
          <div class="field">
            <label>Дата матча</label>
            <input type="date" id="csDate" value="${esc(initDate)}">
          </div>
          <div class="field">
            <label>Название соперника (если нет в лиге)</label>
            <input id="csCustomOpp" maxlength="40" value="${esc(opts.customOpp || '')}" placeholder="Авто из Команды B">
          </div>
          <div class="field">
            <label>Турнир (необязательно)</label>
            <input id="csEvent" maxlength="40" value="${esc(initEvent)}" placeholder="ERTV Winter Cup">
          </div>
          <div class="field">
            <label>Ссылка на матч CyberShoke</label>
            <input id="csUrl" maxlength="300" value="${esc(initUrl)}" placeholder="https://cybershoke.net/match/...">
          </div>
        </div>

        <div class="cscalc-paste-box">
          <div class="cscalc-paste-head">
            <b>Быстрая вставка результатов с CyberShoke</b>
            <div class="cscalc-paste-controls">
              <select id="csColOrder" title="Порядок колонок в таблице">
                <option value="auto">Колонки: Авто (K / D / A)</option>
                <option value="kda">Порядок: K · D · A · ADR · HS%</option>
                <option value="kad">Порядок: K · A · D · ADR · HS%</option>
              </select>
              <button type="button" class="secondary" id="csParseBtn">РАСПОЗНАТЬ ТАБЛИЦУ</button>
              <button type="button" class="secondary" id="csFillRostersBtn">ЗАПОЛНИТЬ ИЗ СОСТАВОВ</button>
            </div>
          </div>
          <textarea class="cscalc-textarea" id="csRawPaste" placeholder="Выдели и скопируй таблицу игроков со страницы матча на CyberShoke (Ctrl+C → Ctrl+V сюда).&#10;Пример строки: s1mple   24   13   5   98.4   58%   или   s1mple 24/13/5 98.4 58%"></textarea>
          <div class="cscalc-paste-foot">
            <span>Калькулятор сам определит карту, счёт, K/D/A, ADR, HS% и автоматически сопоставит ники с игроками команд ERTV.</span>
            <span id="csRoundsBadge" class="hltv-mono" style="color:#ffd970;font-weight:700"></span>
          </div>
        </div>

        <div class="cscalc-table-wrap">
          <table class="cscalc-table">
            <thead>
              <tr>
                <th>Сторона</th>
                <th>Игрок в базе ERTV</th>
                <th>K</th>
                <th>D</th>
                <th>A</th>
                <th>ADR</th>
                <th>HS%</th>
                <th>KAST%</th>
                <th>Impact</th>
                <th>Rating 2.0</th>
                <th></th>
              </tr>
            </thead>
            <tbody id="csCalcTbody"></tbody>
          </table>
        </div>

        <div class="cscalc-footer">
          <div class="cscalc-formula-note">
            HLTV 2.0 = 0.0073·KAST + 0.3591·KPR − 0.5329·DPR + 0.2372·Impact + 0.0032·ADR + 0.1587<br>
            Пустой KAST% рассчитывается автоматически. Все данные сразу синхронизируются в базе ERTV.
          </div>
          <div class="cscalc-actions">
            <button type="button" class="secondary" id="csAddRowBtn">+ СТРОКА</button>
            <button type="button" class="cancel" id="csCancelBtn">Закрыть</button>
            <button type="button" class="addbtn" id="csSaveBtn">СОХРАНИТЬ СТАТИСТИКУ МАТЧА</button>
          </div>
        </div>
      </div>

      <div id="csCalcHistoryPane" ${calcTab !== 'history' ? 'hidden' : ''}>
        ${
          batches.length
            ? `<div class="cscalc-history-list">
                ${batches
                  .map(
                    (b) => `<div class="cscalc-history-item">
                      <div class="cscalc-history-main">
                        <b>${esc(b.teamAName)} vs ${esc(b.teamBName)} — ${esc(b.scoreA)}:${esc(b.scoreB)} (${esc(b.map)})</b>
                        <span>${esc(b.date || '—')} · Игроков записано: ${b.entries.length}${b.event ? ' · ' + esc(b.event) : ''}</span>
                      </div>
                      <div class="hltv-row-actions">
                        ${b.isBatch ? `<button type="button" class="secondary" data-edit-batch="${esc(b.batchId)}">РЕДАКТИРОВАТЬ</button>` : ''}
                        <button type="button" class="hltv-mini-btn danger" data-del-batch="${esc(b.batchId)}">УДАЛИТЬ</button>
                      </div>
                    </div>`
                  )
                  .join('')}
              </div>`
            : `<div class="hltv-empty-box"><b>Сохранённых матчей пока нет</b>Перейди во вкладку «+ Новый матч», чтобы записать первый матч с CyberShoke.</div>`
        }
      </div>
    `;

    // Tab switching
    box.querySelectorAll('[data-ctab]').forEach((btn) => {
      btn.onclick = () => {
        calcTab = btn.dataset.ctab;
        renderCalcModal({
          keepRows: true,
          teamAId: $('#csTeamA')?.value ?? teamAId,
          teamBId: $('#csTeamB')?.value ?? teamBId,
          map: $('#csMap')?.value ?? initMap,
          scoreA: num($('#csScoreA')?.value, initScoreA),
          scoreB: num($('#csScoreB')?.value, initScoreB),
          date: $('#csDate')?.value ?? initDate,
          customOpp: $('#csCustomOpp')?.value ?? '',
          event: $('#csEvent')?.value ?? initEvent,
          sourceUrl: $('#csUrl')?.value ?? initUrl,
        });
      };
    });

    // Render rows & bind events
    if (calcTab === 'editor') {
      renderCalcRows();
      updateRoundsBadge();

      $('#csScoreA').oninput = () => {
        updateRoundsBadge();
        recomputeAllRowPreviews();
      };
      $('#csScoreB').oninput = () => {
        updateRoundsBadge();
        recomputeAllRowPreviews();
      };

      $('#csFillRostersBtn').onclick = () => {
        const a = $('#csTeamA').value;
        const b = $('#csTeamB').value;
        calcRows = buildDefaultRowsFromTeams(a, b);
        renderCalcRows();
        api().toast('Составы команд подставлены в таблицу');
      };

      $('#csAddRowBtn').onclick = () => {
        calcRows.push({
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
        renderCalcRows();
      };

      $('#csParseBtn').onclick = () => {
        const raw = $('#csRawPaste').value;
        if (!raw.trim()) return api().toast('Вставь текст таблицы с CyberShoke');
        const parsed = parseCyberShokeText(raw, $('#csColOrder').value);
        if (!parsed.rows.length) {
          return api().toast('Не удалось распознать строки — проверь формат (Ник K D A ADR HS%)');
        }
        if (parsed.map) $('#csMap').value = parsed.map;
        if (parsed.scoreA !== null && parsed.scoreB !== null) {
          $('#csScoreA').value = parsed.scoreA;
          $('#csScoreB').value = parsed.scoreB;
          updateRoundsBadge();
        }
        const allPlayers = getAllRosterPlayers();
        const prefTeams = [$('#csTeamA').value, $('#csTeamB').value].filter(Boolean);
        const half = Math.ceil(parsed.rows.length / 2);

        calcRows = parsed.rows.map((r, idx) => {
          const matchedKey = matchPlayerKey(r.rawNick, allPlayers, prefTeams);
          let side = r.side || (idx < half ? 'A' : 'B');
          if (matchedKey) {
            const tid = matchedKey.split(':')[0];
            if (tid === $('#csTeamA').value) side = 'A';
            else if (tid === $('#csTeamB').value) side = 'B';
          }
          return {
            side,
            playerKey: matchedKey,
            rawNick: r.rawNick,
            kills: r.kills,
            deaths: r.deaths,
            assists: r.assists,
            adr: r.adr,
            hs: r.hs,
            kast: r.kast,
          };
        });
        renderCalcRows();
        const matchedCount = calcRows.filter((r) => r.playerKey).length;
        api().toast(`Распознано строк: ${calcRows.length} · Привязано к игрокам ERTV: ${matchedCount}`);
      };

      $('#csCancelBtn').onclick = closeCalculator;
      $('#csSaveBtn').onclick = saveCalcMatch;
    }

    // Bind history edit / delete
    box.querySelectorAll('[data-edit-batch]').forEach((btn) => {
      btn.onclick = () => {
        const bid = btn.dataset.editBatch;
        const batch = batches.find((x) => x.batchId === bid);
        if (!batch) return;
        editingBatchId = bid;
        calcTab = 'editor';
        renderCalcModal({
          teamAId: batch.teamAId,
          teamBId: batch.teamBId,
          map: batch.map,
          scoreA: batch.scoreA,
          scoreB: batch.scoreB,
          date: batch.date,
          customOpp: batch.teamBId ? '' : batch.teamBName,
          event: batch.event,
          sourceUrl: batch.sourceUrl,
          rows: batch.entries.map((e) => ({
            side: e.side,
            playerKey: e.playerKey,
            rawNick: e.playerName,
            kills: e.match.kills ?? 0,
            deaths: e.match.deaths ?? 0,
            assists: e.match.assists ?? 0,
            adr: e.match.adr ?? 0,
            hs: e.match.hs ?? 0,
            kast: e.match.kast ?? '',
          })),
        });
      };
    });

    box.querySelectorAll('[data-del-batch]').forEach((btn) => {
      btn.onclick = () => {
        const bid = btn.dataset.delBatch;
        const allTeams = api().read('teams');
        let removed = 0;
        for (const t of allTeams) {
          for (let i = 0; i < 5; i++) {
            const p = t.players?.[i];
            if (p && Array.isArray(p.hltvMatches)) {
              const before = p.hltvMatches.length;
              p.hltvMatches = p.hltvMatches.filter((m) =>
                bid.startsWith('single:') ? `single:${m.id}` !== bid : m.batchId !== bid
              );
              removed += before - p.hltvMatches.length;
            }
          }
        }
        api().save('teams', allTeams);
        api().render();
        renderCalcModal({ keepRows: true });
        api().toast(`Удалено записей из профилей: ${removed}`);
      };
    });
  }

  function currentCalcRounds() {
    const a = Math.max(0, num($('#csScoreA')?.value, 13));
    const b = Math.max(0, num($('#csScoreB')?.value, 9));
    return Math.max(1, a + b);
  }

  function updateRoundsBadge() {
    const el = $('#csRoundsBadge');
    if (el) el.textContent = `Всего раундов: ${currentCalcRounds()}`;
  }

  function renderCalcRows() {
    const tbody = $('#csCalcTbody');
    if (!tbody) return;
    const { read, esc } = api();
    const teams = read('teams');
    const rounds = currentCalcRounds();

    const playerOptionsHtml = (selectedKey) => {
      let html = '<option value="">— Не сохранять (пропустить) —</option>';
      for (const t of teams) {
        html += `<optgroup label="${esc(t.name)}">`;
        for (let i = 0; i < 5; i++) {
          const p = t.players?.[i];
          const name = typeof p === 'string' ? p : p?.name || `Игрок ${i + 1}`;
          const key = `${t.id}:${i}`;
          html += `<option value="${esc(key)}" ${key === selectedKey ? 'selected' : ''}>${esc(name)} (${esc(t.name)})</option>`;
        }
        html += '</optgroup>';
      }
      return html;
    };

    tbody.innerHTML = calcRows
      .map((r, idx) => {
        const c = computeMapStats({ ...r, rounds });
        const tier = ratingTier(c.rating, true);
        return `<tr data-crow="${idx}">
          <td>
            <select class="side-sel" data-cf="side">
              <option value="A" ${r.side === 'A' ? 'selected' : ''}>Team A</option>
              <option value="B" ${r.side === 'B' ? 'selected' : ''}>Team B</option>
            </select>
          </td>
          <td>
            <select class="player-sel" data-cf="playerKey">${playerOptionsHtml(r.playerKey)}</select>
            ${r.rawNick && !r.playerKey ? `<div style="font-size:10.5px;color:#ffd970;margin-top:3px">Ник из текста: ${esc(r.rawNick)}</div>` : ''}
          </td>
          <td><input class="num" type="number" min="0" max="120" data-cf="kills" value="${r.kills}"></td>
          <td><input class="num" type="number" min="0" max="120" data-cf="deaths" value="${r.deaths}"></td>
          <td><input class="num" type="number" min="0" max="80" data-cf="assists" value="${r.assists}"></td>
          <td><input class="num" type="number" min="0" max="300" step="0.1" data-cf="adr" value="${r.adr}"></td>
          <td><input class="num" type="number" min="0" max="100" step="1" data-cf="hs" value="${r.hs}"></td>
          <td><input class="num" type="number" min="0" max="100" step="1" data-cf="kast" value="${r.kast}" placeholder="Авто"></td>
          <td class="cscalc-computed" data-out="impact">${c.impact.toFixed(2)}</td>
          <td class="cscalc-computed ${tier}" data-out="rating">${c.rating.toFixed(2)}</td>
          <td><button type="button" class="hltv-mini-btn danger" data-del-crow="${idx}" title="Удалить строку">×</button></td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('tr[data-crow]').forEach((tr) => {
      const idx = Number(tr.dataset.crow);
      tr.querySelectorAll('[data-cf]').forEach((inp) => {
        const eventName = inp.tagName === 'SELECT' ? 'change' : 'input';
        inp.addEventListener(eventName, () => {
          const field = inp.dataset.cf;
          if (field === 'side' || field === 'playerKey') {
            calcRows[idx][field] = inp.value;
            if (field === 'playerKey' && inp.value) {
              const tid = inp.value.split(':')[0];
              if (tid === $('#csTeamA')?.value) calcRows[idx].side = 'A';
              else if (tid === $('#csTeamB')?.value) calcRows[idx].side = 'B';
              tr.querySelector('[data-cf="side"]').value = calcRows[idx].side;
            }
          } else if (field === 'kast') {
            calcRows[idx].kast = inp.value.trim() === '' ? '' : num(inp.value, 0);
          } else {
            calcRows[idx][field] = num(inp.value, 0);
          }
          updateRowPreview(tr, calcRows[idx]);
        });
      });

      const delBtn = tr.querySelector('[data-del-crow]');
      if (delBtn) {
        delBtn.onclick = () => {
          calcRows.splice(idx, 1);
          renderCalcRows();
        };
      }
    });
  }

  function updateRowPreview(tr, row) {
    const c = computeMapStats({ ...row, rounds: currentCalcRounds() });
    const tier = ratingTier(c.rating, true);
    const impEl = tr.querySelector('[data-out="impact"]');
    const ratEl = tr.querySelector('[data-out="rating"]');
    if (impEl) impEl.textContent = c.impact.toFixed(2);
    if (ratEl) {
      ratEl.textContent = c.rating.toFixed(2);
      ratEl.className = `cscalc-computed ${tier}`;
    }
  }

  function recomputeAllRowPreviews() {
    const tbody = $('#csCalcTbody');
    if (!tbody) return;
    tbody.querySelectorAll('tr[data-crow]').forEach((tr) => {
      const idx = Number(tr.dataset.crow);
      if (calcRows[idx]) updateRowPreview(tr, calcRows[idx]);
    });
  }

  function saveCalcMatch() {
    const { read, save, render, toast, id } = api();
    const validRows = calcRows.filter((r) => r.playerKey && (r.kills > 0 || r.deaths > 0 || r.adr > 0 || r.assists > 0));
    if (!validRows.length) {
      return toast('Выбери хотя бы одного игрока ERTV и заполни его статистику');
    }

    const teams = read('teams');
    const teamAId = $('#csTeamA')?.value || '';
    const teamBId = $('#csTeamB')?.value || '';
    const teamA = teams.find((x) => x.id === teamAId);
    const teamB = teams.find((x) => x.id === teamBId);
    const customOpp = ($('#csCustomOpp')?.value || '').trim();
    const map = $('#csMap')?.value || 'Dust2';
    const scoreA = Math.max(0, num($('#csScoreA')?.value, 13));
    const scoreB = Math.max(0, num($('#csScoreB')?.value, 9));
    const rounds = Math.max(1, scoreA + scoreB);
    const date = $('#csDate')?.value || new Date().toISOString().slice(0, 10);
    const event = ($('#csEvent')?.value || '').trim();
    const sourceUrl = ($('#csUrl')?.value || '').trim();

    const batchId = editingBatchId || id();

    // If editing an existing batch, clear old batch entries across all players first
    if (editingBatchId) {
      for (const t of teams) {
        for (let i = 0; i < 5; i++) {
          const p = t.players?.[i];
          if (p && Array.isArray(p.hltvMatches)) {
            p.hltvMatches = p.hltvMatches.filter((m) => m.batchId !== editingBatchId);
          }
        }
      }
    }

    const nameA = teamA?.name || 'Команда A';
    const nameB = teamB?.name || customOpp || 'Соперник';

    let savedCount = 0;
    for (const r of validRows) {
      const [tid, slotStr] = r.playerKey.split(':');
      const slot = Number(slotStr);
      const targetTeam = teams.find((x) => x.id === tid);
      if (!targetTeam || !Number.isInteger(slot) || slot < 0 || slot > 4) continue;

      const pSlot = ensurePlayerSlot(targetTeam, slot);
      const isSideA = r.side === 'A';
      const myScore = isSideA ? scoreA : scoreB;
      const oppScore = isSideA ? scoreB : scoreA;
      const opponent = isSideA ? nameB : nameA;

      pSlot.hltvMatches.push({
        id: id(),
        batchId,
        side: r.side,
        teamAId,
        teamBId,
        teamAName: nameA,
        teamBName: nameB,
        scoreA,
        scoreB,
        date,
        opponent,
        map,
        score: `${myScore}:${oppScore}`,
        result: myScore > oppScore ? 'W' : myScore < oppScore ? 'L' : 'D',
        rounds,
        kills: Math.max(0, Math.round(num(r.kills, 0))),
        deaths: Math.max(0, Math.round(num(r.deaths, 0))),
        assists: Math.max(0, Math.round(num(r.assists, 0))),
        adr: Math.round(Math.max(0, num(r.adr, 0)) * 10) / 10,
        hs: Math.round(clamp(num(r.hs, 0), 0, 100)),
        kast: r.kast === '' || r.kast === null || r.kast === undefined ? '' : Math.round(clamp(num(r.kast, 0), 0, 100)),
        event,
        sourceUrl,
      });
      savedCount++;
    }

    save('teams', teams);
    render();
    if ($('#view-roster-player')?.classList.contains('active')) renderPlayer();
    editingBatchId = null;
    closeCalculator();
    toast(`Статистика сохранена для ${savedCount} игроков и синхронизирована!`);
  }

  /* ------------------------------------------------------------------------
     5. MODAL CLOSE WIRING & PUBLIC BRIDGE
     ------------------------------------------------------------------------ */
  document.addEventListener('DOMContentLoaded', () => {
    const closeBtn = $('#closeCsCalc');
    if (closeBtn) closeBtn.onclick = closeCalculator;
    const modal = $('#csCalcModal');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeCalculator();
      });
    }
    const matchesCalcBtn = $('#openCsCalcMatches');
    if (matchesCalcBtn) {
      matchesCalcBtn.onclick = () => openCalculator({});
    }
  });

  window.ERTV_HLTV = {
    openPlayer,
    renderPlayer,
    openCalculator,
    aggregatePlayerStats,
    ratingTier,
    computeMapStats,
    parseCyberShokeText,
    matchPlayerKey,
    getAllRosterPlayers,
    ensurePlayerSlot,
    CS2_MAPS,
    MAP_ALIASES,
  };
})();
