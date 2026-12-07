// src/middleware/admin.js
export async function adminMiddleware(c, next) {
  const url = new URL(c.req.url);
  const db = c.env.curling_league;

  // Skip authentication checks on public assets or the login routes themselves
  if (
    url.pathname.startsWith('/login') ||
    url.pathname.startsWith('/api/login') ||
    url.pathname.startsWith('/static')
  ) {
    return next();
  }

  // 1. Extract the session cookie
  const cookieHeader = c.req.header('Cookie') || '';
  const match = cookieHeader.match(/session=([^;]+)/);
  const token = match ? match[1] : null;

  let userRole = 'guest';
  let userId = null;

  if (token) {
    const now = Math.floor(Date.now() / 1000);

    // 2. Look up the session token in D1
    const session = await db
      .prepare(
        `
      SELECT sessions.user_id, users.role
      FROM sessions
      JOIN users ON sessions.user_id = users.id
      WHERE sessions.token = ? AND sessions.expires_at > ?
    `,
      )
      .bind(token, now)
      .first();

    if (session) {
      userId = session.user_id;
      userRole = session.role;
    }
  }

  // 3. Save details to Hono context for downstream handlers
  c.set('userId', userId);
  c.set('role', userRole);

  // 4. If they need to be an admin but aren't, bounce them using HX-Redirect or a 302
  const isAdminRoute = url.pathname.startsWith('/admin') || url.pathname.startsWith('/api/admin');
  if (isAdminRoute && userRole !== 'admin') {
    const loginUrl = `/login?next=${encodeURIComponent(url.pathname)}`;
    const isHtmx = c.req.header('HX-Request') === 'true';

    if (isHtmx) {
      return c.text('Unauthorized redirecting...', 200, { 'HX-Redirect': loginUrl });
    }
    return c.redirect(new URL(loginUrl, c.req.url).toString(), 302);
  }

  return next();
}
