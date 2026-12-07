// src/helpers/auth.js
export async function getSessionRole(c) {
  const cookieHeader = c.req.header('Cookie') || '';
  const match = cookieHeader.match(/session=([^;]+)/);
  const token = match ? match[1] : null;

  if (!token) return 'user';

  try {
    const now = Math.floor(Date.now() / 1000);
    const session = await c.env.curling_league
      .prepare(
        `
      SELECT users.role
      FROM sessions
      JOIN users ON sessions.user_id = users.id
      WHERE sessions.token = ? AND sessions.expires_at > ?
    `,
      )
      .bind(token, now)
      .first();

    return session ? session.role : 'user';
  } catch (error) {
    console.error('Helper session lookup failed:', error);
    return 'user';
  }
}
