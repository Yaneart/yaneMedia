const { createServer } = require('node:http');
const { hashPassword } = require('../../src/auth/password');

// Keep both servers and PostgreSQL on isolated loopback. Only the browser driver
// on the host can access this socket in the private task directory.
module.exports = async function bridge(db, name, target, handover) {
  const hash = await hashPassword('fixture-password');
  await db.query(
    `insert into users(handle,display_name,email_verified_at,email,password_hash)
    values ('owner_a','Owner A',now(),'a@example.org',$1),('owner_b','Owner B',now(),'b@example.org',$1)`,
    [hash],
  );
  await db.query(`insert into continue_watching_items(user_id,media_ref,source_ref,position_seconds)
    select id,'work_00000000-0000-4000-8000-000000000002','direct',77 from users where handle='owner_a'`);
  const pilot = handover && (await require('./library-switch.cjs')(db, name, target, handover));
  await new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      if (pilot && (await pilot.control(req.url, req.headers.cookie))) return res.end();
      if (req.url === '/done') {
        res.end();
        server.close(resolve);
        return;
      }
      if (req.url === '/state') {
        const { rows } =
          await db.query(`select handle,kind,right(media_ref,1) ref,position from users join (
        select user_id,media_ref,'history' kind,0 as position from history_items
        union all select user_id,media_ref,'favorites',0 from favorites
        union all select user_id,media_ref,'progress',position_seconds from continue_watching_items
        ${pilot ? "union all select user_id,media_ref,'rating',value from ratings" : ''}
        ) items on user_id=id order by 1,2,3`);
        res.end(JSON.stringify(rows.map((r) => [r.handle, r.kind, r.ref, Number(r.position)])));
        return;
      }
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const { host, connection, ...headers } = req.headers;
      const result = await fetch(target + req.url, {
        method: req.method,
        headers,
        body: body.length ? Buffer.concat(body) : undefined,
      });
      for (const key of [
        'set-cookie',
        'content-type',
        'x-pilot-owner',
        'cache-control',
        'retry-after',
      ]) {
        if (result.headers.has(key)) res.setHeader(key, result.headers.get(key));
      }
      res.writeHead(result.status);
      res.end(await result.text());
    });
    server.on('error', reject);
    server.listen({ path: '/output/' + name + '.sock', writableAll: true });
    const timer = setTimeout(() => reject(Error('Browser did not finish ' + name)), 45000);
    server.on('close', () => {
      clearTimeout(timer);
      pilot?.close();
    });
  });
};
