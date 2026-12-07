// src/worker.js
import { Hono } from 'hono';
import { adminMiddleware } from './middleware/admin.js';
import { pdfsMiddleware } from './middleware/pdfs.js';
import { resourcesMiddleware } from './middleware/resources.js';
import { authRoutes } from './routes/auth.js';
import { publicApiRoutes } from './routes/public-api.js';
import { adminRoutes } from './routes/admin.js';

const app = new Hono();

// Asset-gating & auth middlewares
app.use('/admin', adminMiddleware);
app.use('/admin/*', adminMiddleware);
app.use('/api/admin/*', adminMiddleware);
app.use('/pdfs/*', pdfsMiddleware);
app.use('/resources', resourcesMiddleware);
app.use('/resources/*', resourcesMiddleware);

// Domain route groups
app.route('/api', authRoutes);
app.route('/api', publicApiRoutes);
app.route('/admin', adminRoutes);

// Fallback to Cloudflare Static Assets
app.all('*', c => c.env.ASSETS.fetch(c.req.raw));

export default app;
