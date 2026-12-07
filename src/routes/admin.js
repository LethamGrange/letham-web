// src/routes/admin.js
import { Hono } from 'hono';
import { getDiaryHtml } from '../helpers/_get-diary-html.js';
import { html } from '../helpers/html.js';
import { createCompetition } from './admin-competitions.js';
import { postScorecard, putScorecard } from './admin-scorecards.js';

export const adminRoutes = new Hono();

adminRoutes.get('/get-club-members', async c => {
  const db = c.env.curling_league;

  try {
    const { results } = await db
      .prepare(
        `
      SELECT
        team_a_skip, team_a_third, team_a_second, team_a_lead,
        team_b_skip, team_b_third, team_b_second, team_b_lead
      FROM matches
    `,
      )
      .all();

    const uniqueNames = new Set();
    results.forEach(match => {
      if (match.team_a_skip) uniqueNames.add(match.team_a_skip.trim());
      if (match.team_a_third) uniqueNames.add(match.team_a_third.trim());
      if (match.team_a_second) uniqueNames.add(match.team_a_second.trim());
      if (match.team_a_lead) uniqueNames.add(match.team_a_lead.trim());

      if (match.team_b_skip) uniqueNames.add(match.team_b_skip.trim());
      if (match.team_b_third) uniqueNames.add(match.team_b_third.trim());
      if (match.team_b_second) uniqueNames.add(match.team_b_second.trim());
      if (match.team_b_lead) uniqueNames.add(match.team_b_lead.trim());
    });

    const sortedPlayers = Array.from(uniqueNames)
      .filter(name => name !== '')
      .sort((a, b) => a.localeCompare(b));

    return c.json(sortedPlayers, 200, { 'Cache-Control': 'public, max-age=60' });
  } catch (error) {
    return c.json([], 500);
  }
});

adminRoutes.get('/get-raw-scorecard-json', async c => {
  const db = c.env.curling_league;
  const matchId = c.req.query('id');

  if (!matchId) {
    return c.json({ error: 'Missing ID' }, 400);
  }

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
      return c.json({ error: 'Match not found' }, 404);
    }

    const payload = {
      id: match.id,
      date: match.match_date,
      time: match.match_time,
      has_extra_ends: match.match_has_extra_ends,
      sheet: match.sheet,
      competition_name: match.competition_name,
      team: {},
      penalty_score_a: match.penalty_score_a,
      penalty_score_b: match.penalty_score_b,
    };

    for (const key of ['a', 'b']) {
      payload.team[key] = {
        name: match[`team_${key}_name`] ?? '',
        players: {
          skip: match[`team_${key}_skip`] ?? '',
          third: match[`team_${key}_third`] ?? '',
          second: match[`team_${key}_second`] ?? '',
          lead: match[`team_${key}_lead`] ?? '',
        },
      };
    }

    const endsArray = [];
    const aArray = match.team_a_ends.split(',');
    const bArray = match.team_b_ends.split(',');
    const length = aArray.length > 8 ? 12 : 8;

    for (let i = 0; i < length; i++) {
      endsArray.push({ a: aArray[i] ?? '', b: bArray[i] ?? '' });
    }
    payload.ends = endsArray;

    return c.json(payload);
  } catch (error) {
    return c.json({ error: error.message }, 500);
  }
});

adminRoutes.get('/get-raw-syllabus-json', async c => {
  const db = c.env.curling_league;
  const compId = c.req.query('id');

  if (!compId) {
    return c.json({ error: 'Missing identity' }, 400);
  }

  const compQuery = db
    .prepare(`SELECT id, name, season_year, kind, sub_kind, reserves FROM competitions WHERE id = ?`)
    .bind(compId);

  const teamsQuery = db
    .prepare(`SELECT id, team_index, team_name FROM competition_teams WHERE competition_id = ? ORDER BY team_index ASC`)
    .bind(compId);

  const playersQuery = db
    .prepare(
      `
      SELECT p.id, p.team_id, p.name, p.role
      FROM team_players p
      JOIN competition_teams t ON p.team_id = t.id
      WHERE t.competition_id = ?
    `,
    )
    .bind(compId);

  const poolPlayersQuery = db
    .prepare(
      `
      SELECT pool.id, pool.team_id, pool.name
      FROM pool_players pool
      JOIN competition_teams t ON pool.team_id = t.id
      WHERE t.competition_id = ?
    `,
    )
    .bind(compId);

  const fixturesQuery = db
    .prepare(
      `SELECT id, fixture_date AS date, fixture_time AS time
       FROM fixtures WHERE competition_id = ? ORDER BY fixture_date ASC`,
    )
    .bind(compId);

  const gamesQuery = db
    .prepare(
      `
      SELECT g.id, g.fixture_id, g.team_a, g.team_b
      FROM games g
      JOIN fixtures f ON g.fixture_id = f.id
      WHERE f.competition_id = ? ORDER BY g.sequence ASC
    `,
    )
    .bind(compId);

  try {
    const [compRes, teamsRes, playersRes, poolRes, fixturesRes, gamesRes] = await db.batch([
      compQuery,
      teamsQuery,
      playersQuery,
      poolPlayersQuery,
      fixturesQuery,
      gamesQuery,
    ]);

    const competition = compRes.results[0];
    if (!competition) {
      return c.json({ error: 'Competition not found' }, 404);
    }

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

    const gamesByFixture = new Map();
    gamesRes.results.forEach(g => {
      if (!gamesByFixture.has(g.fixture_id)) gamesByFixture.set(g.fixture_id, []);
      gamesByFixture.get(g.fixture_id).push(g);
    });

    const teams = teamsRes.results;
    teams.forEach(team => {
      team.name = team.team_name;
      team.index = team.team_index;
      team.players = playersByTeam.get(team.id) ?? [];
      team.pool_players = poolPlayersByTeam.get(team.id) ?? [];
    });
    competition.teams = teams;

    const fixtures = fixturesRes.results;
    fixtures.forEach(fixture => {
      fixture.games = gamesByFixture.get(fixture.id) ?? [];
    });
    competition.fixtures = fixtures;

    return c.json(competition);
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

adminRoutes.post('/submit-scorecard', postScorecard);
adminRoutes.put('/submit-scorecard', putScorecard);

adminRoutes.delete('/delete-scorecard', async c => {
  const db = c.env.curling_league;
  const matchId = c.req.query('id');

  if (!matchId) {
    return c.text('Missing match ID', 400);
  }

  try {
    await db.prepare('DELETE FROM matches WHERE id = ?').bind(matchId).run();
    return c.text('', 200);
  } catch (error) {
    return c.text('Database error', 500);
  }
});

adminRoutes.delete('/delete-syllabus', async c => {
  const db = c.env.curling_league;
  const compId = c.req.query('id');

  if (!compId) {
    return c.text('Missing competition tracking identifier.', 400);
  }

  try {
    await db.prepare(`DELETE FROM competitions WHERE id = ?`).bind(compId).run();
    const diaryHtml = await getDiaryHtml(db);

    return c.html(
      html`
        <div id="diary-preview">
          <p style="color: var(--green-6); font-weight: bold; margin-bottom: var(--size-2);">
            ✓ Competition permanently deleted.
          </p>
          ${diaryHtml}
        </div>
      `,
    );
  } catch (error) {
    return c.text(`Purge operation failed: ${error.message}`, 500);
  }
});

adminRoutes.delete('/delete-fixture-round', async c => {
  const db = c.env.curling_league;
  const compId = c.req.query('compId');
  const date = c.req.query('date');
  const time = c.req.query('time');

  if (!compId || !date) {
    return c.text('Missing fixture identifiers.', 400);
  }

  try {
    await db
      .prepare(
        `
      DELETE FROM fixtures
      WHERE competition_id = ?
        AND fixture_date = ?
        AND (fixture_time = ? OR (fixture_time IS NULL AND ? IS NULL))
    `,
      )
      .bind(compId, date, time, time)
      .run();

    const diaryHtml = await getDiaryHtml(db);
    return c.html(html`<div id="diary-preview">${diaryHtml}</div>`);
  } catch (error) {
    return c.text(`Fixture deletion failed: ${error.message}`, 500);
  }
});

adminRoutes.post('/competitions', createCompetition);

adminRoutes.delete('/competitions/:id', async c => {
  const db = c.env.curling_league;
  const compId = c.req.param('id');

  if (!compId) {
    return c.text('Missing competition tracking identifier.', 400);
  }

  try {
    await db.prepare(`DELETE FROM competitions WHERE id = ?`).bind(compId).run();
    return c.json({ success: true, id: compId });
  } catch (error) {
    return c.json({ error: error.message }, 500);
  }
});
