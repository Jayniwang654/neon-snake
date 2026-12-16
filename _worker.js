// Neon Snake leaderboard API (Cloudflare Pages advanced mode)
// GET  /api/leaderboard?mode=經典&diff=normal  -> top 20 for that mode+difficulty
// POST /api/leaderboard {name,score,mode,diff,level,length} -> {ok,rank} within mode+diff
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/leaderboard') {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS leaderboard (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           name TEXT NOT NULL,
           score INTEGER NOT NULL,
           mode TEXT,
           diff TEXT DEFAULT '',
           level INTEGER,
           length INTEGER,
           created_at TEXT DEFAULT (datetime('now'))
         )`
      ).run();
      try { await env.DB.prepare(`ALTER TABLE leaderboard ADD COLUMN diff TEXT DEFAULT ''`).run(); } catch (e) {}

      if (request.method === 'GET') {
        const mode = url.searchParams.get('mode') || '';
        const diff = url.searchParams.get('diff') || '';
        let stmt;
        if (mode) {
          stmt = env.DB.prepare(
            `SELECT name, score, mode, diff, level, length, created_at AS at
             FROM leaderboard WHERE mode = ? AND COALESCE(diff,'') = ?
             ORDER BY score DESC, id ASC LIMIT 20`
          ).bind(mode, diff);
        } else {
          stmt = env.DB.prepare(
            `SELECT name, score, mode, diff, level, length, created_at AS at
             FROM leaderboard ORDER BY score DESC, id ASC LIMIT 20`
          );
        }
        const { results } = await stmt.all();
        return Response.json(results);
      }

      if (request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch (e) {
          return Response.json({ ok: false, error: 'bad json' }, { status: 400 });
        }
        const name = String(body.name || '玩家').slice(0, 12);
        const score = Math.max(0, Math.min(99999999, parseInt(body.score, 10) || 0));
        const mode = String(body.mode || '').slice(0, 16);
        const diff = String(body.diff || '').slice(0, 16);
        const level = parseInt(body.level, 10) || 1;
        const length = parseInt(body.length, 10) || 0;
        await env.DB.prepare(
          `INSERT INTO leaderboard (name, score, mode, diff, level, length) VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(name, score, mode, diff, level, length).run();
        const row = await env.DB.prepare(
          `SELECT COUNT(*) AS c FROM leaderboard
           WHERE mode = ? AND COALESCE(diff,'') = ? AND score > ?`
        ).bind(mode, diff, score).first();
        return Response.json({ ok: true, rank: (row ? row.c : 0) + 1 });
      }

      return Response.json({ ok: false, error: 'method not allowed' }, { status: 405 });
    }
    return env.ASSETS.fetch(request);
  }
};
