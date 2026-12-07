// src/middleware/pdfs.js
const ROLES = {
  public: 0,
  member: 1,
  admin: 2,
};

export async function pdfsMiddleware(c, next) {
  const url = new URL(c.req.url);

  let requiredRole = 'public';
  if (url.pathname.startsWith('/pdfs/members/')) {
    requiredRole = 'member';
  }
  if (url.pathname.startsWith('/pdfs/admin-only/')) {
    requiredRole = 'admin';
  }

  if (requiredRole !== 'public') {
    const cookieHeader = c.req.header('Cookie') || '';
    const match = cookieHeader.match(/(?:^|; )session=([^;]*)/);
    const sessionToken = match ? match[1] : null;

    if (!sessionToken) {
      return c.redirect(`${url.origin}/login?next=${encodeURIComponent(url.pathname)}`, 302);
    }

    const db = c.env.curling_league;
    const nowSeconds = Math.floor(Date.now() / 1000);

    const userSession = await db
      .prepare(
        `
        SELECT s.user_id, u.role
        FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE s.token = ? AND s.expires_at > ?
      `,
      )
      .bind(sessionToken, nowSeconds)
      .first();

    if (!userSession) {
      return c.redirect(`${url.origin}/login?next=${encodeURIComponent(url.pathname)}`, 302);
    }

    const userRole = userSession.role || 'member';
    if (ROLES[userRole] < ROLES[requiredRole]) {
      return c.text('Forbidden: Insufficient Permissions', 403);
    }
  }

  return next();
}
