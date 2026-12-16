async function ensure(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS scores(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, score INTEGER NOT NULL,
    mode TEXT, level INTEGER, length INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP)`).run();
}
export default {
  async fetch(request, env){
    const url = new URL(request.url);
    if(url.pathname === '/api/leaderboard'){
      await ensure(env.DB);
      if(request.method === 'GET'){
        const {results} = await env.DB.prepare(
          "SELECT name,score,mode,level,length,created_at AS at FROM scores ORDER BY score DESC LIMIT 20").all();
        return Response.json(results);
      }
      if(request.method === 'POST'){
        let d; try{ d = await request.json(); }
        catch{ return Response.json({error:'bad request'},{status:400}); }
        const name = String(d.name||'玩家').slice(0,12) || '玩家';
        const score = Math.max(0, Math.min(parseInt(d.score)||0, 10000000));
        const mode = String(d.mode||'').slice(0,20);
        const level = parseInt(d.level)||1;
        const length = parseInt(d.length)||0;
        await env.DB.prepare("INSERT INTO scores(name,score,mode,level,length) VALUES(?,?,?,?,?)")
          .bind(name,score,mode,level,length).run();
        const row = await env.DB.prepare("SELECT COUNT(*) AS c FROM scores WHERE score>?").bind(score).first();
        return Response.json({ok:true, rank:row.c+1});
      }
      return Response.json({error:'method not allowed'},{status:405});
    }
    return env.ASSETS.fetch(request);
  }
};
