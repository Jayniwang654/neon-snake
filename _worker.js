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
const MODE_ALIAS={'經典':'classic','街機':'arcade','迷宮':'maze','禪模式':'zen','縮圈':'shrink','AI 對戰':'ai','每日挑戰':'daily','每日':'daily'};
const DIFF_ALIAS={'簡單':'easy','普通':'normal','困難':'hard','地獄':'hell'};
const normMode=m=>MODE_ALIAS[m]||m, normDiff=d=>DIFF_ALIAS[d]||d;
const modeVariants=m=>[...new Set([m,...Object.keys(MODE_ALIAS).filter(k=>MODE_ALIAS[k]===m)])];
const diffVariants=d=>[...new Set([d,...Object.keys(DIFF_ALIAS).filter(k=>DIFF_ALIAS[k]===d)])];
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
    if (url.pathname === '/api/room') {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, offer TEXT, answer TEXT, host TEXT, guest TEXT, updated_at TEXT DEFAULT (datetime('now')))`).run();
      try { await env.DB.prepare(`ALTER TABLE rooms ADD COLUMN state TEXT`).run(); } catch(e){}
      try { await env.DB.prepare(`ALTER TABLE rooms ADD COLUMN input TEXT`).run(); } catch(e){}
      if (request.method === 'GET') {
        const code = (url.searchParams.get('code') || '').toUpperCase().slice(0,8);
        const row = await env.DB.prepare(`SELECT code, offer, answer, host, guest, state, input FROM rooms WHERE code=?`).bind(code).first();
        return Response.json(row || { ok:false, error:'not found' });
      }
      if (request.method === 'POST') {
        let body; try { body = await request.json(); } catch(e){ return Response.json({ok:false},{status:400}); }
        const code = String(body.code||'').toUpperCase().slice(0,8);
        if (!/^[A-Z0-9]{4,8}$/.test(code)) return Response.json({ok:false,error:'bad code'},{status:400});
        if (body.action === 'create') {
          await env.DB.prepare(`INSERT OR REPLACE INTO rooms (code, offer, answer, host, guest, updated_at) VALUES (?,?,NULL,?,NULL,datetime('now'))`)
            .bind(code, String(body.offer||'').slice(0,20000), String(body.host||'').slice(0,16)).run();
          return Response.json({ok:true});
        }
        if (body.action === 'join') {
          const res = await env.DB.prepare(`UPDATE rooms SET answer=?, guest=?, updated_at=datetime('now') WHERE code=? AND answer IS NULL`)
            .bind(String(body.answer||'').slice(0,20000), String(body.guest||'').slice(0,16), code).run();
          return Response.json({ok: !!(res && res.meta && res.meta.changes===1)});
        }
        if (body.action === 'state') {
          await env.DB.prepare(`UPDATE rooms SET state=?, updated_at=datetime('now') WHERE code=?`)
            .bind(String(body.state||'').slice(0,30000), code).run();
          return Response.json({ok:true});
        }
        if (body.action === 'input') {
          await env.DB.prepare(`UPDATE rooms SET input=?, updated_at=datetime('now') WHERE code=?`)
            .bind(String(body.input||'').slice(0,2000), code).run();
          return Response.json({ok:true});
        }
        if (body.action === 'close') {
          await env.DB.prepare(`DELETE FROM rooms WHERE code=?`).bind(code).run();
          return Response.json({ok:true});
        }
      }
      return Response.json({ok:false},{status:405});
    }
    if (url.pathname === '/api/rankings') {
      const type = url.searchParams.get('type') || 'achievements';
      try {
        const { results } = await env.DB.prepare(`SELECT name, data FROM accounts`).all();
        const rows = [];
        for (const r of results) {
          let d = {};
          try { d = JSON.parse(r.data || '{}'); } catch (e) {}
          let v = 0;
          if (type === 'achievements') v = Object.keys(d.achDone || {}).length;
          else if (type === 'coins') v = d.coins || 0;
          else if (type === 'best') v = d.best || 0;
          else if (type === 'total') v = (d.stats && d.stats.totalScore) || 0;
          else if (type === 'collection') v = ['skins','themes','heads','trails','fruitPacks','titles'].reduce((a,k)=>a+Object.keys(d[k]||{}).length,0);
          if (v > 0) rows.push({ name: r.name, value: v });
        }
        rows.sort((a,b)=>b.value-a.value);
        return Response.json(rows.slice(0,20));
      } catch (e) { return Response.json([]); }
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
        const mode = normMode(url.searchParams.get('mode') || '');
        const period = url.searchParams.get('period') || '';
        const diff = normDiff(url.searchParams.get('diff') || '');
        const since = period === 'week' ? " AND created_at >= datetime('now','-7 days')" : '';
        let stmt;
        if (mode) {
          const mv=modeVariants(mode), dv=diffVariants(diff);
          stmt = env.DB.prepare(
            `SELECT name, score, mode, diff, level, length, created_at AS at
             FROM leaderboard WHERE mode IN (${mv.map(()=>'?').join(',')}) AND COALESCE(diff,'') IN (${dv.map(()=>'?').join(',')})` + since + `
             ORDER BY score DESC, id ASC LIMIT 400`
          ).bind(...mv, ...dv);
        } else {
          stmt = env.DB.prepare(
            `SELECT name, score, mode, diff, level, length, created_at AS at
             FROM leaderboard WHERE 1=1` + since + ` ORDER BY score DESC, id ASC LIMIT 200`
          );
        }
        const { results } = await stmt.all();
        const dedup = new Map();
        for (const r of results) {
          r.mode = normMode(r.mode); r.diff = normDiff(r.diff||'');
          const base = r.name.replace(/（訪客）$/,'');
          const key = [base,r.score,r.level,r.length].join('|');
          const prev = dedup.get(key);
          if (!prev || (prev.name.endsWith('（訪客）') && !r.name.endsWith('（訪客）'))) dedup.set(key,r);
        }
        const merged=[...dedup.values()].sort((a,b)=>b.score-a.score);
        const seen = {};
        const top = [];
        for (const r of merged) {
          seen[r.name] = (seen[r.name] || 0) + 1;
          if (seen[r.name] <= 3) top.push(r);
          if (top.length >= 20) break;
        }
        return Response.json(top);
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
        const mode = normMode(String(body.mode || '').slice(0, 16));
        const diff = normDiff(String(body.diff || '').slice(0, 16));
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
