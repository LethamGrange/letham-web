// src/routes/public-api.js
import { Hono } from 'hono';
import { getSessionRole } from '../helpers/auth.js';
import { getDiaryHtml } from '../helpers/_get-diary-html.js';
import { renderUpdatedResultsList } from '../helpers/_render.js';
import { html } from '../helpers/html.js';

export const publicApiRoutes = new Hono();

publicApiRoutes.get('/competitions', async c => {
  const db = c.env.curling_league;
  const compQuery = db.prepare(`SELECT id, name, season_year, kind, sub_kind, reserves FROM competitions`);

  try {
    const [compRes] = await db.batch([compQuery]);
    return c.json(compRes.results);
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

publicApiRoutes.get('/competitions/all', async c => {
  const db = c.env.curling_league;
  const season = c.req.query('season') || new Date().getFullYear().toString();

  const compsQuery = db
    .prepare(
      `SELECT id, name, season_year, kind, sub_kind, reserves FROM competitions WHERE season_year = ? ORDER BY name ASC`,
    )
    .bind(season);

  const teamsQuery = db
    .prepare(
      `
      SELECT t.id, t.competition_id, t.team_index, t.team_name
      FROM competition_teams t
      JOIN competitions c ON t.competition_id = c.id
      WHERE c.season_year = ?
      ORDER BY t.team_index ASC
    `,
    )
    .bind(season);

  const playersQuery = db
    .prepare(
      `
      SELECT p.id, p.team_id, p.name, p.role
      FROM team_players p
      JOIN competition_teams t ON p.team_id = t.id
      JOIN competitions c ON t.competition_id = c.id
      WHERE c.season_year = ?
    `,
    )
    .bind(season);

  const poolPlayersQuery = db
    .prepare(
      `
      SELECT pool.id, pool.team_id, pool.name
      FROM pool_players pool
      JOIN competition_teams t ON pool.team_id = t.id
      JOIN competitions c ON t.competition_id = c.id
      WHERE c.season_year = ?
    `,
    )
    .bind(season);

  const fixturesQuery = db
    .prepare(
      `
      SELECT f.id, f.competition_id, f.fixture_date AS date, f.fixture_time AS time
      FROM fixtures f
      JOIN competitions c ON f.competition_id = c.id
      WHERE c.season_year = ?
      ORDER BY f.fixture_date ASC
    `,
    )
    .bind(season);

  const gamesQuery = db
    .prepare(
      `
      SELECT g.id, g.fixture_id, g.team_a, g.team_b
      FROM games g
      JOIN fixtures f ON g.fixture_id = f.id
      JOIN competitions c ON f.competition_id = c.id
      WHERE c.season_year = ?
      ORDER BY g.sequence ASC
    `,
    )
    .bind(season);

  try {
    const [compsRes, teamsRes, playersRes, poolRes, fixturesRes, gamesRes] = await db.batch([
      compsQuery,
      teamsQuery,
      playersQuery,
      poolPlayersQuery,
      fixturesQuery,
      gamesQuery,
    ]);

    const competitions = compsRes.results;

    const playersByTeam = new Map();
    playersRes.results.forEach(p => {
      if (!playersByTeam.has(p.team_id)) playersByTeam.set(p.team_id, []);
      playersByTeam.get(p.team_id).push(p);
    });

    const poolPlayersByTeam = new Map();
    poolRes.results.forEach(p => {
      if (!poolPlayersByTeam.has(p.team_id)) poolPlayersByTeam.set(p.team_id, []);
      poolPlayersByTeam.get(p.team_id).push(p);
    });

    const teamsByComp = new Map();
    teamsRes.results.forEach(t => {
      t.name = t.team_name;
      t.index = t.team_index;
      t.players = playersByTeam.get(t.id) ?? [];
      t.pool_players = poolPlayersByTeam.get(t.id) ?? [];

      if (!teamsByComp.has(t.competition_id)) teamsByComp.set(t.competition_id, []);
      teamsByComp.get(t.competition_id).push(t);
    });

    const gamesByFixture = new Map();
    gamesRes.results.forEach(g => {
      if (!gamesByFixture.has(g.fixture_id)) gamesByFixture.set(g.fixture_id, []);
      gamesByFixture.get(g.fixture_id).push(g);
    });

    const fixturesByComp = new Map();
    fixturesRes.results.forEach(f => {
      f.games = gamesByFixture.get(f.id) ?? [];

      if (!fixturesByComp.has(f.competition_id)) fixturesByComp.set(f.competition_id, []);
      fixturesByComp.get(f.competition_id).push(f);
    });

    competitions.forEach(comp => {
      const compTeams = teamsByComp.get(comp.id) ?? [];
      comp.teams = compTeams;

      const teamNameMap = new Map(compTeams.map(t => [t.id, t.team_name]));
      const compFixtures = fixturesByComp.get(comp.id) ?? [];

      compFixtures.forEach(fixture => {
        fixture.games.forEach(game => {
          game.team_a_name = teamNameMap.get(game.team_a) || 'TBD';
          game.team_b_name = teamNameMap.get(game.team_b) || 'TBD';
        });
      });

      comp.fixtures = compFixtures;
    });

    return c.json(competitions);
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

publicApiRoutes.get('/competitions/:id', async c => {
  const db = c.env.curling_league;
  const compId = c.req.param('id');

  if (!compId) {
    return c.json({ error: 'Missing identity' }, 400);
  }

  const compQuery = db
    .prepare(`SELECT id, name, season_year, kind, sub_kind, reserves FROM competitions WHERE id = ?`)
    .bind(compId);

  try {
    const [compRes] = await db.batch([compQuery]);
    const competition = compRes.results[0];
    if (!competition) {
      return c.json({ error: 'Competition not found' }, 404);
    }
    return c.json(competition);
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

publicApiRoutes.get('/diary', async c => {
  const db = c.env.curling_league;
  const cacheHeaders = { 'Cache-Control': 'public, max-age=60' };

  try {
    const { results: timeline } = await db
      .prepare(
        `
      SELECT
        f.fixture_date AS rawDate,
        f.fixture_time AS rawTime,
        c.id AS compId,
        c.name AS competitionName,
        c.kind AS competitionKind
      FROM fixtures f
      JOIN competitions c ON f.competition_id = c.id
      JOIN games g ON g.fixture_id = f.id
      GROUP BY f.fixture_date, f.fixture_time, c.name
      ORDER BY f.fixture_date ASC, f.fixture_time ASC
    `,
      )
      .all();

    if (!timeline || timeline.length === 0) {
      return c.json({ success: true, diary: [] }, 200, cacheHeaders);
    }

    const uniqueCompIds = [...new Set(timeline.map(row => row.compId))];
    const placeholders = uniqueCompIds.map(() => '?').join(',');

    const { results: allTeams } = await db
      .prepare(
        `SELECT id, competition_id, team_name AS name, team_index FROM competition_teams WHERE competition_id IN (${placeholders}) ORDER BY team_index ASC`,
      )
      .bind(...uniqueCompIds)
      .all();

    const { results: allPlayers } = await db
      .prepare(
        `
        SELECT p.team_id, p.name, p.role
        FROM team_players p
        JOIN competition_teams t ON p.team_id = t.id
        WHERE t.competition_id IN (${placeholders})
      `,
      )
      .bind(...uniqueCompIds)
      .all();

    const { results: allPools } = await db
      .prepare(
        `
        SELECT p.team_id, p.name
        FROM pool_players p
        JOIN competition_teams t ON p.team_id = t.id
        WHERE t.competition_id IN (${placeholders})
      `,
      )
      .bind(...uniqueCompIds)
      .all();

    const { results: allFixtures } = await db
      .prepare(
        `SELECT id, competition_id, fixture_date AS date, fixture_time AS time FROM fixtures WHERE competition_id IN (${placeholders}) ORDER BY fixture_date ASC`,
      )
      .bind(...uniqueCompIds)
      .all();

    const { results: allGames } = await db
      .prepare(
        `
        SELECT g.id, g.fixture_id, g.team_a, g.team_b
        FROM games g
        JOIN fixtures f ON g.fixture_id = f.id
        WHERE f.competition_id IN (${placeholders})
      `,
      )
      .bind(...uniqueCompIds)
      .all();

    const { results: allReserves } = await db
      .prepare(
        `SELECT competition_id, player_name AS name FROM competition_reserves WHERE competition_id IN (${placeholders})`,
      )
      .bind(...uniqueCompIds)
      .all();

    const diaryEntries = timeline.map(row => {
      const compTeams = allTeams
        .filter(t => t.competition_id === row.compId)
        .map(team => ({
          ...team,
          players: allPlayers.filter(p => p.team_id === team.id),
          pool_players: allPools.filter(p => p.team_id === team.id),
        }));

      const compFixtures = allFixtures
        .filter(f => f.competition_id === row.compId)
        .map(fix => ({
          ...fix,
          games: allGames.filter(g => g.fixture_id === fix.id),
        }));

      const compReserves = allReserves.filter(r => r.competition_id === row.compId);

      const formattedDate = new Date(row.rawDate).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });

      let formattedTime = '';
      if (row.rawTime) {
        const [hours, minutes] = row.rawTime.split(':');
        const h = parseInt(hours, 10);
        const ampm = h >= 12 ? 'pm' : 'am';
        const displayHours = h % 12 === 0 ? 12 : h % 12;
        formattedTime = `${displayHours}.${minutes}${ampm}`;
      }

      return {
        rawDate: row.rawDate,
        rawTime: row.rawTime,
        date: formattedDate,
        time: formattedTime,
        game: row.competitionName,
        kind: row.competitionKind,
        fullCompData: {
          id: row.compId,
          name: row.competitionName,
          type: row.competitionKind,
          teams: compTeams,
          fixtures: compFixtures,
          reserves: compReserves,
        },
      };
    });

    return c.json({ success: true, diary: diaryEntries }, 200, cacheHeaders);
  } catch (error) {
    return c.json({ success: false, error: error.message }, 500, cacheHeaders);
  }
});

publicApiRoutes.get('/get-diary', async c => {
  const db = c.env.curling_league;
  try {
    const diaryHtml = await getDiaryHtml(db);
    return c.html(`<div id="diary-preview">${diaryHtml}</div>`);
  } catch (error) {
    return c.html(`<div id="diary-preview" style="color:var(--red-6)">Query Error: ${error.message}</div>`);
  }
});

publicApiRoutes.get('/get-scores', async c => {
  return renderUpdatedResultsList(c.env.curling_league);
});

publicApiRoutes.get('/get-scorecard-detail', async c => {
  const db = c.env.curling_league;
  const matchId = c.req.query('id');

  if (!matchId) {
    return c.html('<p>Missing scorecard identifier.</p>', 400);
  }

  const userRole = c.get('role') ?? (await getSessionRole(c));
  const isAdmin = userRole === 'admin';

  try {
    const matchResult = await db
      .prepare(
        `
      SELECT m.*, tA.name AS team_a_name, tB.name AS team_b_name
      FROM matches m
      JOIN clubs_or_rinks tA ON m.team_a_id = tA.id
      JOIN clubs_or_rinks tB ON m.team_b_id = tB.id
      WHERE m.id = ?
    `,
      )
      .bind(matchId)
      .run();

    const match = matchResult.results[0];
    if (!match) {
      return c.html('<p>Scorecard details not found.</p>', 404);
    }

    let teamAEnds = match.team_a_ends.split(',');
    const expectedEnds = teamAEnds.length > 8 ? 12 : 8;

    if (teamAEnds.length < expectedEnds)
      teamAEnds = [...teamAEnds, ...Array.from({ length: expectedEnds - teamAEnds.length }, () => '')];

    let teamBEnds = match.team_b_ends.split(',');
    if (teamBEnds.length < expectedEnds)
      teamBEnds = [...teamBEnds, ...Array.from({ length: expectedEnds - teamBEnds.length }, () => '')];

    let tableHeaders = html`<th style="text-align: left; padding: var(--size-2);">Team Rink</th>`;
    let teamARows = '';
    let teamBRows = '';

    for (let i = 1; i <= expectedEnds; i++) {
      let endLabel = i.toString();
      if (i === 11) endLabel = 'EE';
      if (i === 12) endLabel = 'EEE';
      if (i > 12) endLabel = `EE<sup>${i - 10}</sup>`;

      tableHeaders += `<th>${endLabel}</th>`;

      teamARows += html`<td style="padding: var(--size-2); font-weight: bold;">${teamAEnds[i - 1] || 'X'}</td>`;
      teamBRows += html`<td style="padding: var(--size-2); font-weight: bold;">${teamBEnds[i - 1] || 'X'}</td>`;
    }
    tableHeaders += html`<th style="padding: var(--size-2);">Total</th>`;

    let penaltyRowHtml = '';
    const penaltyA = match.penalty_score_a || 0;
    const penaltyB = match.penalty_score_b || 0;

    if (penaltyA !== 0 || penaltyB !== 0) {
      penaltyRowHtml = html`
        <tr style="background: var(--surface-3); font-style: italic; color: var(--text-3); font-size: var(--font-size-0);">
          <td style="text-align: left; padding: var(--size-1) var(--size-2);">Shorthanded Penalty</td>
          <td colspan="${expectedEnds}" style="text-align: left; padding: var(--size-1) var(--size-2);">
            <div style="display: flex; justify-content: space-between; width: 100%;">
              <span><strong>${match.team_a_name}:</strong> ${penaltyA > 0 ? '+' : ''}${penaltyA} pts</span>
              <span><strong>${match.team_b_name}:</strong> ${penaltyB > 0 ? '+' : ''}${penaltyB} pts</span>
            </div>
          </td>
          <td></td>
        </tr>
      `;
    }

    const adminButtons = isAdmin
      ? html`
          <div class="scorecard-admin-actions" style="--anchor-id: --menu-${match.id};">
            <button class="popover-trigger" popovertarget="menu-${match.id}" title="Scorecard Actions">⋮</button>
            <div id="menu-${match.id}" class="popover-menu" popover>
              <button
                type="button"
                class="popover-item edit-action"
                popovertarget="menu-${match.id}"
                popovertargetaction="hide"
                onclick="this.dispatchEvent(new CustomEvent('edit-scorecard-request', { bubbles: true, detail: { matchId: ${match.id} } }))"
              >
                <span>✏️</span> <span>Edit Scorecard</span>
              </button>
              <hr class="popover-divider" />
              <button
                class="popover-item delete-action"
                hx-delete="/admin/delete-scorecard?id=${match.id}"
                hx-target="#expanded-scorecard-${match.id}"
                hx-swap="outerHTML"
                hx-confirm="⚠️ CRITICAL WARNING:

Are you completely sure you want to permanently delete this scorecard?"
              >
                <span>🗑️</span> <span>Delete Scorecard</span>
              </button>
            </div>
          </div>
        `
      : '';

    const detailHtml = html`
      <div
        id="expanded-scorecard-${match.id}"
        class="match-card detailed-view"
        style="border: 2px solid var(--brand, var(--link)); padding: var(--size-3); margin-bottom: var(--size-3); border-radius: var(--radius-2); background: var(--surface-default);"
      >
        <header
          style="display: flex; justify-content: space-between; font-size: var(--font-size-0); color: var(--text-2); margin-bottom: var(--size-3); border-bottom: 1px solid var(--border); padding-bottom: var(--size-1);"
        >
          <span><strong>${match.competition_name}</strong></span>
          <span>${match.match_date} @ ${match.match_time} — <strong>Sheet ${match.sheet}</strong></span>
        </header>
        <div class="scorecard-scroll-wrapper" style="width: 100%; overflow-x: auto; margin-bottom: var(--size-3);">
          <table
            border="1"
            style="border-collapse: collapse; width: 100%; text-align: center; min-width: 500px; border: 1px solid var(--border);"
          >
            <thead style="background: var(--surface-2);">
              <tr>
                ${tableHeaders}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td
                  style="text-align: left; padding: var(--size-2); font-weight: ${match.final_score_a > match.final_score_b ? 'bold' : 'normal'};"
                >
                  ${match.team_a_name}
                </td>
                ${teamARows}
                <td
                  style="background: var(--surface-2); font-weight: bold; padding: var(--size-2); font-size: var(--font-size-2); color: var(--brand);"
                >
                  ${match.final_score_a}
                </td>
              </tr>
              <tr>
                <td
                  style="text-align: left; padding: var(--size-2); font-weight: ${match.final_score_b > match.final_score_a ? 'bold' : 'normal'};"
                >
                  ${match.team_b_name}
                </td>
                ${teamBRows}
                <td
                  style="background: var(--surface-2); font-weight: bold; padding: var(--size-2); font-size: var(--font-size-2); color: var(--brand);"
                >
                  ${match.final_score_b}
                </td>
              </tr>
              ${penaltyRowHtml}
            </tbody>
          </table>
        </div>
        <div
          class="rosters-grid"
          style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--size-3); font-size: var(--font-size-1); background: var(--surface-2); padding: var(--size-3); border-radius: var(--radius-1);"
        >
          <div>
            <strong style="color: var(--text-1);">${match.team_a_name} Lineup:</strong>
            <ul style="list-style: none; padding: 0; margin: var(--size-1) 0 0 0; color: var(--text-2);">
              <li><strong>Skip:</strong> ${match.team_a_skip || ''}</li>
              <li><strong>Third:</strong> ${match.team_a_third || ''}</li>
              <li><strong>Second:</strong> ${match.team_a_second || ''}</li>
              <li><strong>Lead:</strong> ${match.team_a_lead || ''}</li>
            </ul>
          </div>
          <div>
            <strong style="color: var(--text-1);">${match.team_b_name} Lineup:</strong>
            <ul style="list-style: none; padding: 0; margin: var(--size-1) 0 0 0; color: var(--text-2);">
              <li><strong>Skip:</strong> ${match.team_b_skip || ''}</li>
              <li><strong>Third:</strong> ${match.team_b_third || ''}</li>
              <li><strong>Second:</strong> ${match.team_b_second || ''}</li>
              <li><strong>Lead:</strong> ${match.team_b_lead || ''}</li>
            </ul>
          </div>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; margin-top: var(--size-3);">
          ${adminButtons}
          <button
            hx-get="/api/get-scores"
            hx-target="#recent-results"
            hx-swap="innerHTML"
            style="background: var(--surface-3); color: var(--text-1); border: 1px solid var(--border); padding: var(--size-1) var(--size-2); border-radius: var(--radius-1); cursor: pointer;"
          >
            Close Details ▴
          </button>
        </div>
      </div>
    `;

    return c.html(detailHtml);
  } catch (error) {
    return c.html(html`<p style="color:var(--red-6);">Error loading scorecard line detail: ${error.message}</p>`, 500);
  }
});

publicApiRoutes.get('/get-syllabus', async c => {
  const db = c.env.curling_league;

  try {
    const { results } = await db
      .prepare(
        `
      SELECT id, name, kind, sub_kind, season_year
      FROM competitions
      ORDER BY name ASC
    `,
      )
      .all();

    if (!results || results.length === 0) {
      return c.html(
        html`<div id="syllabus-viewer" class="empty-state">
          <p>No competitions have been configured in the syllabus yet.</p>
        </div>`,
      );
    }

    const compCards = results
      .map(comp => {
        const displayKind = comp.kind.charAt(0).toUpperCase() + comp.kind.slice(1);

        return html`
          <div
            class="syllabus-card summary-view"
            hx-get="/api/get-syllabus-detail?id=${comp.id}"
            hx-target="this"
            hx-swap="outerHTML"
            style="border: 1px solid var(--border); padding: var(--size-3); margin-bottom: var(--size-3); border-radius: var(--radius-2); cursor: pointer; transition: background 0.2s;"
            onmouseover="this.style.background='var(--surface-2)'"
            onmouseout="this.style.background='none'"
          >
            <header style="display: flex; justify-content: space-between; align-items: center;">
              <h3 style="margin: 0; font-size: var(--font-size-2); color: var(--brand);">${comp.name}</h3>
              <span style="font-size: var(--font-size-0); color: var(--text-3); font-weight: bold;"
                >${comp.season_year}</span
              >
            </header>

            <div
              style="margin-top: var(--size-2); font-size: var(--font-size-1); color: var(--text-2); display: flex; gap: var(--size-3);"
            >
              <span><strong>Format:</strong> ${displayKind}</span>
              <span><strong>Tracking:</strong> ${comp.sub_kind === 'full' ? 'All Teams' : 'Partial (Us Only)'}</span>
            </div>

            <div
              style="margin-top: var(--size-2); font-size: var(--font-size-0); color: var(--text-3); text-align: center; border-top: 1px dashed var(--border); padding-top: var(--size-1);"
            >
              Click to view registered teams, rosters & reserves ▾
            </div>
          </div>
        `;
      })
      .join('');

    return c.html(html`<div id="syllabus-viewer" class="syllabus-list">${compCards}</div>`, 200, {
      'Cache-Control': 'no-cache',
    });
  } catch (error) {
    return c.html(html`<div id="syllabus-viewer" style="color:var(--red-6)">Error: ${error.message}</div>`);
  }
});

publicApiRoutes.get('/get-syllabus-detail', async c => {
  const db = c.env.curling_league;
  const compId = c.req.query('id');

  if (!compId) {
    return c.html(html`<p>Missing identifier.</p>`, 400);
  }

  try {
    const comp = await db.prepare(`SELECT * FROM competitions WHERE id = ?`).bind(compId).first();

    const { results: reserves } = await db
      .prepare(`SELECT player_name FROM competition_reserves WHERE competition_id = ? ORDER BY player_name ASC`)
      .bind(compId)
      .all();

    const { results: teams } = await db
      .prepare(`SELECT id, team_name, team_index FROM competition_teams WHERE competition_id = ? ORDER BY team_index ASC`)
      .bind(compId)
      .all();

    const { results: players } = await db
      .prepare(`SELECT p.* FROM team_players p JOIN competition_teams t ON p.team_id = t.id WHERE t.competition_id = ?`)
      .bind(compId)
      .all();

    const { results: pools } = await db
      .prepare(`SELECT p.* FROM pool_players p JOIN competition_teams t ON p.team_id = t.id WHERE t.competition_id = ?`)
      .bind(compId)
      .all();

    const { results: fixtures } = await db
      .prepare(
        `
      SELECT
        f.fixture_date, f.fixture_time, f.sheet, f.external_versus, f.team_a_index, f.team_b_index,
        tA.team_name AS team_a_name, tB.team_name AS team_b_name
      FROM fixtures f
      LEFT JOIN competition_teams tA ON f.competition_id = tA.competition_id AND f.team_a_index = tA.team_index
      LEFT JOIN competition_teams tB ON f.competition_id = tB.competition_id AND f.team_b_index = tB.team_index
      WHERE f.competition_id = ?
      ORDER BY f.fixture_date ASC, f.fixture_time ASC, f.sheet ASC
    `,
      )
      .bind(compId)
      .all();

    const teamsHtml = teams
      .map(team => {
        const teamRoster = players.filter(p => p.team_id === team.id);
        const teamPool = pools.filter(p => p.team_id === team.id);

        const skipName = teamRoster.find(p => p.role === 'skip')?.player_name || 'Unassigned';
        const regularPlayers = teamRoster.filter(p => p.role !== 'skip').map(p => p.player_name);

        const regularList = regularPlayers.length > 0 ? regularPlayers.join(', ') : 'No additional players listed';
        const poolList = teamPool.length > 0 ? teamPool.map(p => p.player_name).join(', ') : 'None';

        return html`
          <div
            style="background: var(--surface-2); padding: var(--size-3); border-radius: var(--radius-1); border-left: 4px solid var(--brand);"
          >
            <strong
              style="font-size: var(--font-size-1); display: block; margin-bottom: var(--size-1); color: var(--text-1);"
              >${team.team_name}</strong
            >
            <ul
              style="list-style: none; padding: 0; margin: 0; font-size: var(--font-size-0); color: var(--text-2); line-height: var(--font-lineheight-2);"
            >
              <li><strong>Skip:</strong> ${skipName}</li>
              <li><strong>Roster Pool:</strong> ${regularList}</li>
              <li><strong>Sub Pool:</strong> ${poolList}</li>
            </ul>
          </div>
        `;
      })
      .join('');

    let fixturesHtml = '';
    if (fixtures.length === 0) {
      fixturesHtml = html`<p style="color: var(--text-3); font-style: italic;">
        No fixtures scheduled for this competition yet.
      </p>`;
    } else {
      const fixturesByDate = {};
      fixtures.forEach(f => {
        const dateKey = f.fixture_date || 'Date to be Confirmed (TBD)';
        if (!fixturesByDate[dateKey]) fixturesByDate[dateKey] = [];
        fixturesByDate[dateKey].push(f);
      });

      fixturesHtml = Object.keys(fixturesByDate)
        .map(date => {
          const gamesList = fixturesByDate[date]
            .map(g => {
              let matchupStr = '';

              if (g.external_versus) {
                matchupStr = `Letham Grange vs <strong>${g.external_versus}</strong>`;
              } else if (g.team_a_name && g.team_b_name) {
                matchupStr = `<strong>${g.team_a_name}</strong> vs <strong>${g.team_b_name}</strong>`;
              } else if (g.team_a_name && !g.team_b_name) {
                matchupStr = `<strong>${g.team_a_name}</strong> <span style="color: var(--text-3); font-style: italic;">(BYE)</span>`;
              } else {
                matchupStr = `<em>Individual Session</em>`;
              }

              const timeString = g.fixture_time ? `@ ${g.fixture_time}` : '';
              const sheetString = g.sheet
                ? html` —
                    <span
                      style="background: var(--surface-3); padding: 1px 5px; border-radius: var(--radius-1); font-size: var(--font-size-0);"
                      >Sheet ${g.sheet}</span
                    >`
                : '';

              return html`<li style="padding: var(--size-1) 0; border-bottom: 1px dashed var(--border);">
                ${matchupStr} ${timeString} ${sheetString}
              </li>`;
            })
            .join('');

          return html`
            <div
              style="margin-bottom: var(--size-2); border: 1px solid var(--border); padding: var(--size-2); border-radius: var(--radius-1); background: var(--surface-2);"
            >
              <div
                style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid var(--border); padding-bottom: 4px; margin-bottom: var(--size-2);"
              >
                <strong style="color: var(--brand); font-size: var(--font-size-1);">📅 ${date}</strong>
                <button
                  hx-delete="/admin/delete-fixture-round?compId=${comp.id}&date=${encodeURIComponent(date)}&time=${encodeURIComponent(fixturesByDate[date][0].fixture_time || '')}"
                  hx-target="#diary-preview"
                  hx-swap="outerHTML"
                  hx-confirm="Are you sure you want to completely cancel and delete this entire draw round for ${date}?"
                  style="background: none; border: none; color: var(--red-6); font-size: var(--font-size-0); cursor: pointer; font-weight: bold;"
                >
                  ✕ Cancel Draw Round
                </button>
              </div>
              <ul
                style="list-style: none; padding: 0 0 0 var(--size-2); margin: 0; font-size: var(--font-size-1); color: var(--text-2);"
              >
                ${gamesList}
              </ul>
            </div>
          `;
        })
        .join('');
    }

    const reservesText =
      reserves.length > 0 ? reserves.map(r => r.player_name).join(', ') : 'No competition-specific reserves listed.';

    const detailHtml = html`
      <div
        class="syllabus-card detailed-view"
        style="border: 2px solid var(--brand); padding: var(--size-3); margin-bottom: var(--size-3); border-radius: var(--radius-2); background: var(--surface-1);"
      >
        <header
          style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: var(--size-2); margin-bottom: var(--size-3);"
        >
          <h3 style="margin: 0; font-size: var(--font-size-3); color: var(--brand);">${comp.name}</h3>
          <span style="font-weight: bold; color: var(--text-3);">${comp.season_year}</span>
        </header>

        <div
          style="background: var(--surface-3); padding: var(--size-2); border-radius: var(--radius-1); margin-bottom: var(--size-3); font-size: var(--font-size-1);"
        >
          <strong>League Reserves:</strong> <span style="color: var(--text-2);">${reservesText}</span>
        </div>

        <h4 style="margin: 0 0 var(--size-2) 0; color: var(--text-1); font-size: var(--font-size-2);">
          Registered Lineups / Rinks
        </h4>
        <div
          style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--size-2); margin-bottom: var(--size-4);"
        >
          ${teamsHtml}
        </div>

        <h4 style="margin: 0 0 var(--size-2) 0; color: var(--text-1); font-size: var(--font-size-2);">
          Competition Draw Schedule
        </h4>
        <div
          class="syllabus-fixtures-grid"
          style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--size-3); margin-bottom: var(--size-3);"
        >
          ${fixturesHtml}
        </div>

        <div
          style="display: flex; justify-content: flex-end; gap: var(--size-2); border-top: 1px solid var(--border); padding-top: var(--size-2);"
        >
          <button
            hx-delete="/admin/delete-syllabus?id=${comp.id}"
            hx-target="#syllabus-viewer"
            hx-swap="outerHTML"
            hx-confirm="⚠️ CRITICAL WARNING:

Are you sure you want to permanently delete '${comp.name}'?

This will purge the league, all registered team rinks, all player rosters, and the entire draw calendar from the system."
            style="background: var(--red-1); color: var(--red-7); border: 1px solid var(--red-3); padding: var(--size-1) var(--size-2); border-radius: var(--radius-1); cursor: pointer; font-weight: bold;"
          >
            Delete Entire Competition 🗑️
          </button>
          <button
            type="button"
            onclick="window.location.href='/admin/syllabus?id=${comp.id}'"
            style="background: var(--surface-3); border: 1px solid var(--border); padding: var(--size-1) var(--size-2); border-radius: var(--radius-1); cursor: pointer; font-weight: bold;"
          >
            Edit Profile ✏️
          </button>
          <button
            hx-get="/api/get-syllabus"
            hx-target="#syllabus-viewer"
            hx-swap="outerHTML"
            style="background: var(--surface-3); color: var(--text-1); border: 1px solid var(--border); padding: var(--size-1) var(--size-2); border-radius: var(--radius-1); cursor: pointer;"
          >
            Close Details ▴
          </button>
        </div>
      </div>
    `;

    return c.html(detailHtml);
  } catch (error) {
    return c.html(html`<p style="color:var(--red-6)">Error loading detail summary: ${error.message}</p>`, 500);
  }
});

publicApiRoutes.get('/get-league-table', async c => {
  const db = c.env.curling_league;
  const targetLeague = c.req.query('league') || 'Bank of Scotland';
  const seasonStart = '2026-07-01';
  const seasonEnd = '2027-03-31';

  try {
    const { results: matches } = await db
      .prepare(
        `
      SELECT
        m.id, m.final_score_a, m.final_score_b, m.team_a_ends, m.team_b_ends,
        m.penalty_score_a, m.penalty_score_b,
        tA.name AS team_a_name, tB.name AS team_b_name
      FROM matches m
      JOIN clubs_or_rinks tA ON m.team_a_id = tA.id
      JOIN clubs_or_rinks tB ON m.team_b_id = tB.id
      WHERE m.competition_name = ?
        AND m.match_date BETWEEN ? AND ?
    `,
      )
      .bind(targetLeague, seasonStart, seasonEnd)
      .all();

    const standings = {};
    const initTeam = name => {
      if (!standings[name]) {
        standings[name] = {
          name,
          played: 0,
          won: 0,
          drawn: 0,
          lost: 0,
          ends_won: 0,
          shots_for: 0,
          shots_against: 0,
          shots_up: 0,
          points: 0,
        };
      }
    };

    matches.forEach(m => {
      initTeam(m.team_a_name);
      initTeam(m.team_b_name);

      const teamA = standings[m.team_a_name];
      const teamB = standings[m.team_b_name];

      const totalScoreA = m.final_score_a + (m.penalty_score_a || 0);
      const totalScoreB = m.final_score_b + (m.penalty_score_b || 0);

      const endsA = m.team_a_ends ? m.team_a_ends.split(',') : [];
      const endsB = m.team_b_ends ? m.team_b_ends.split(',') : [];

      let matchEndsWonA = 0;
      let matchEndsWonB = 0;

      for (let i = 0; i < Math.max(endsA.length, endsB.length); i++) {
        const valA = parseInt(endsA[i], 10) || 0;
        const valB = parseInt(endsB[i], 10) || 0;
        if (valA > 0) matchEndsWonA++;
        if (valB > 0) matchEndsWonB++;
      }

      teamA.played++;
      teamA.shots_for += totalScoreA;
      teamA.shots_against += totalScoreB;
      teamA.ends_won += matchEndsWonA;

      teamB.played++;
      teamB.shots_for += totalScoreB;
      teamB.shots_against += totalScoreA;
      teamB.ends_won += matchEndsWonB;

      if (totalScoreA > totalScoreB) {
        teamA.won++;
        teamA.points += 2;
        teamB.lost++;
      } else if (totalScoreB > totalScoreA) {
        teamB.won++;
        teamB.points += 2;
        teamA.lost++;
      } else {
        teamA.drawn++;
        teamA.points += 1;
        teamB.drawn++;
        teamB.points += 1;
      }
    });

    const sortedStandings = Object.values(standings).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.ends_won !== a.ends_won) return b.ends_won - a.ends_won;
      const shotsUpA = a.shots_for - a.shots_against;
      const shotsUpB = b.shots_for - b.shots_against;
      if (shotsUpB !== shotsUpA) return shotsUpB - shotsUpA;
      return b.shots_for - a.shots_for;
    });

    if (sortedStandings.length === 0) {
      return c.html(
        html`<p style="color: var(--text-3); padding: var(--size-2);">
          No matches have been logged for ${targetLeague} this season.
        </p>`,
      );
    }

    const tableRows = sortedStandings
      .map((row, index) => {
        const shotsUp = row.shots_for - row.shots_against;
        return html`
          <tr>
            <td style="font-weight: bold; text-align: center;">${index + 1}</td>
            <td style="text-align: left; font-weight: var(--font-weight-6);">${row.name}</td>
            <td>${row.played}</td>
            <td>${row.won}</td>
            <td>${row.drawn}</td>
            <td>${row.lost}</td>
            <td style="font-weight: var(--font-weight-6); color: var(--text-1);">${row.ends_won}</td>
            <td>${row.shots_for}</td>
            <td>${row.shots_against}</td>
            <td style="color: ${shotsUp >= 0 ? 'var(--green-7)' : 'var(--red-7)'};">
              ${shotsUp > 0 ? '+' : ''}${shotsUp}
            </td>
            <td style="font-weight: bold; color: var(--brand); font-size: var(--font-size-2);">${row.points}</td>
          </tr>
        `;
      })
      .join('');

    const tableHtml = html`
      <div class="scorecard-scroll-wrapper" style="width: 100%; overflow-x: auto;">
        <table
          border="1"
          style="border-collapse: collapse; width: 100%; text-align: center; min-width: 650px; border: 1px solid var(--border);"
        >
          <thead style="background: var(--surface-2);">
            <tr>
              <th style="width: 40px;">Pos</th>
              <th style="text-align: left;">Rink / Skip Name</th>
              <th>P</th>
              <th>W</th>
              <th>D</th>
              <th>L</th>
              <th title="Ends Won" style="color: var(--brand);">EW</th>
              <th>F</th>
              <th>A</th>
              <th>+/-</th>
              <th>Pts</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows}
          </tbody>
        </table>
      </div>
    `;

    return c.html(tableHtml);
  } catch (error) {
    return c.html(html`<p style="color:var(--red-6);">Error calculating league table: ${error.message}</p>`, 500);
  }
});

publicApiRoutes.post('/submit-contact', async c => {
  try {
    const formData = await c.req.raw.formData();
    const turnstileToken = formData.get('cf-turnstile-response');
    const secretKey = c.env.TURNSTILE_SECRET;

    const verifyResponse = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: secretKey,
        response: turnstileToken,
      }),
    });

    const verifyResult = await verifyResponse.json();
    if (!verifyResult.success) {
      return c.html(
        html`<p style="color: var(--red); padding: 1rem; border: 1px solid var(--red); border-radius: 0.5rem;">
          Security verification failed. Please refresh and try again.
        </p>`,
        403,
      );
    }

    const firstName = formData.get('first_name');
    const lastName = formData.get('last_name');
    const email = formData.get('email');
    const queryType = formData.get('query');
    const message = formData.get('message');

    const successHTML = html`
      <div id="contact-container" style="text-align: center; padding: var(--size-4) 0;">
        <h1 style="color: var(--primary, #000); margin-bottom: var(--size-2);">Thank You!</h1>
        <p>
          Thanks for reaching out, <strong>${firstName}</strong>. We've received your request regarding "${queryType}"
          and our team will be in touch with you soon.
        </p>
      </div>
    `;

    if (c.env.CONTACT_TO_ADDRESS) {
      const apiBody = JSON.stringify({
        sender: {
          name: 'LGCC Contact Form',
          email: 'no-reply@lethamgrangecurling.org',
        },
        to: [
          {
            email: c.env.CONTACT_TO_ADDRESS,
            name: 'Site Administrator',
          },
        ],
        replyTo: {
          email: String(email),
          name: `${firstName} ${lastName}`,
        },
        subject: `New Contact Submission: ${queryType}`,
        htmlContent: html`
          <h3>New Message Received From LGCC Website</h3>
          <p><strong>Name:</strong> ${firstName} ${lastName}</p>
          <p><strong>Email:</strong> ${email}</p>
          <p><strong>Query Type:</strong> ${queryType}</p>
          <p><strong>Message:</strong></p>
          <div style="padding: 1rem; background: #f4f4f5; border-left: 4px solid #71717a; white-space: pre-wrap;">
            ${message}
          </div>
        `,
      });

      const brevoResponse = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': c.env.BREVO_API_KEY,
        },
        body: apiBody,
      });

      if (!brevoResponse.ok) {
        const errorText = await brevoResponse.text();
        console.error('Brevo API Error Details:', errorText);
      }
    }

    return c.html(successHTML);
  } catch (error) {
    return c.html(html`<p style="color: var(--red);">Server error. Please try submitting again later.</p>`, 500);
  }
});
