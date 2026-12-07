// src/middleware/resources.js
export async function resourcesMiddleware(c, next) {
  const url = new URL(c.req.url);

  const cookieHeader = c.req.header('Cookie') || '';
  const match = cookieHeader.match(/(?:^|; )session=([^;]*)/);
  const sessionToken = match ? match[1] : null;

  if (sessionToken) {
    const db = c.env.curling_league;
    const nowSeconds = Math.floor(Date.now() / 1000);

    const activeSession = await db
      .prepare('SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?')
      .bind(sessionToken, nowSeconds)
      .first();

    if (activeSession) {
      return c.env.ASSETS.fetch(new URL('/resources/private/', url.origin));
    }
  }

  return next();
}
