// Neon Snake API (Cloudflare Pages advanced mode)
// GET  /api/leaderboard?mode=&diff= -> top 20
// POST /api/leaderboard {name,score,mode,diff,level,length} -> {ok,rank}
// POST /api/account {name,pin} -> register or login, returns {ok,isNew,data}
// POST /api/account/save {name,pin,data} -> {ok}
async function hashPin(name, pin) {
  const buf = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode('neon-snake:' + name + ':' + pin));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/account' || url.pathname === '/api/account/save') {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS accounts (
           name TEXT PRIMARY KEY,
           pin_hash TEXT NOT NULL,
           data TEXT DEFAULT '{}',
           rev INTEGER DEFAULT 1,
           updated_at TEXT DEFAULT (datetime('now'))
         )`).run();
      if (request.method !== 'POST')
        return Response.json({ ok: false, error: 'method not allowed' }, { status: 405 });
      let body;
      try { body = await request.json(); } catch (e) {
        return Response.json({ ok: false, error: 'bad json' }, { status: 400 });
      }
      const name = String(body.name || '').trim().slice(0, 12);
      const pin = String(body.pin || '');
      if (!name || !/^\d{4}$/.test(pin))
        return Response.json({ ok: false, error: 'need name and 4-digit pin' }, { status: 400 });
      try { await env.DB.prepare(`ALTER TABLE accounts ADD COLUMN rev INTEGER DEFAULT 1`).run(); } catch (e) {}
      const hash = await hashPin(name, pin);
      const row = await env.DB.prepare(
        `SELECT pin_hash, data, COALESCE(rev,1) AS rev FROM accounts WHERE name = ?`).bind(name).first();
      if (url.pathname === '/api/account') {
        if (!row) {
          await env.DB.prepare(
            `INSERT INTO accounts (name, pin_hash, data) VALUES (?, ?, '{}')`)
            .bind(name, hash).run();
          return Response.json({ ok: true, isNew: true, data: {}, rev: 1 });
        }
        if (row.pin_hash !== hash)
          return Response.json({ ok: false, error: 'wrong pin' }, { status: 401 });
        let data = {};
        try { data = JSON.parse(row.data || '{}'); } catch (e) {}
        return Response.json({ ok: true, isNew: false, data, rev: row.rev });
      }
      // save
      if (!row || row.pin_hash !== hash)
        return Response.json({ ok: false, error: 'wrong pin' }, { status: 401 });
      try { await env.DB.prepare(`ALTER TABLE accounts ADD COLUMN rev INTEGER DEFAULT 1`).run(); } catch (e) {}
      const clientRev = parseInt(body.rev, 10);
      // v23: rev 必須存在且與伺服器完全一致才准保存。
      // 舊版畫面（v22 以前）不帶 rev，一律 409，杜絕舊畫面覆蓋新資料。
      const conflict = (r) => {
        let cur = {};
        try { cur = JSON.parse(r.data || '{}'); } catch (e) {}
        return Response.json({ ok: false, error: 'conflict', data: cur, rev: r.rev }, { status: 409 });
      };
      if (isNaN(clientRev) || clientRev !== row.rev) return conflict(row);
      const data = JSON.stringify(body.data || {}).slice(0, 65536);
      const newRev = row.rev + 1;
      // 原子更新：WHERE 帶 rev，兩個同版保存同時進來只有一個成功
      const res = await env.DB.prepare(
        `UPDATE accounts SET data = ?, rev = ?, updated_at = datetime('now') WHERE name = ? AND COALESCE(rev,1) = ?`)
        .bind(data, newRev, name, row.rev).run();
      if (!res || !res.meta || res.meta.changes !== 1) {
        const latest = await env.DB.prepare(
          `SELECT data, COALESCE(rev,1) AS rev FROM accounts WHERE name = ?`).bind(name).first();
        return conflict(latest || row);
      }
      return Response.json({ ok: true, rev: newRev });
    }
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
        let name = String(body.name || '玩家').trim().slice(0, 12);
        // 訪客成績加後綴與帳號區分；冒用已註冊 ID 又沒正確密碼也視為訪客
        let isGuest = body.guest === true;
        if (!isGuest) {
          try {
            const acct = await env.DB.prepare(`SELECT pin_hash FROM accounts WHERE name = ?`).bind(name).first();
            if (acct) {
              const pin = String(body.pin || '');
              if (!/^\d{4}$/.test(pin) || (await hashPin(name, pin)) !== acct.pin_hash) isGuest = true;
            }
          } catch (e) {}
        }
        if (isGuest && !name.endsWith('（訪客）')) name = (name + '（訪客）').slice(0, 16);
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
