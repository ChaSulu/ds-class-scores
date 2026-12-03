const allowedRooms = ["e55d513fba951cf0289097adc3f941c2c760cfd4cfc8dc7b9bc31faf3a4e44a3","e16a3a3516f0934feb7df2c9d335346a7f965f9ed18d4ac7b40c87c538ce571f"];

import {isDualPath, handleDual} from '../dual/dual.mjs';
import classroomAssets from '../dual/embedded-assets.mjs';

function loadClassroomAsset(file) {
  if (Object.hasOwn(classroomAssets,file)) return new Response(classroomAssets[file]);
  if (file==='oop-python/runtime.js') return Response.redirect('https://chasulu.github.io/ds-practice-room/dual/oop-python/runtime.js',302);
  return new Response(null,{status:404});
}

const headers = {
  'Access-Control-Allow-Origin': 'https://chasulu.github.io',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8'
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers });
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
const caps = [10, 15, 40, 6, 29];
const adminVerifier = '__RANK_ADMIN_HASH__';
const adminPage = '__RANK_ADMIN_PAGE__';
const examContentKey = '__CLASS_EXAM_CONTENT_KEY__';

function normalizedNumber(value) {
  const number = typeof value==='string' ? value.normalize('NFKC').trim().toUpperCase() : '';
  return /^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(number) ? number : null;
}

const privateHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const adminJson = (value,status=200) => Response.json(value,{status,headers:privateHeaders});
const adminError = (error,status) => adminJson({error},status);

const defaultLoginCopy = {title:'学生登录',description:'请输入自己的学号，继续上次练习或开始新试卷。',button:'进入考场'};
const loginCopyLimits = {title:30,description:100,button:16};

async function readLoginCopy(db, room) {
  const value=await db.prepare('SELECT title,description,button FROM login_copy WHERE room=?').bind(room).first();
  return {value:value ?? defaultLoginCopy};
}

async function saveLoginCopy(db, room, input) {
  const value={};
  for (const [field,limit] of Object.entries(loginCopyLimits)) {
    const raw=input?.[field];
    const text=typeof raw==='string' ? raw.trim() : '';
    if (!text || text.length>limit) return adminError('invalid_request',400);
    value[field]=text;
  }
  await db.prepare(`INSERT INTO login_copy(room,title,description,button) VALUES (?,?,?,?)
    ON CONFLICT(room) DO UPDATE SET title=excluded.title,description=excluded.description,button=excluded.button`)
    .bind(room,value.title,value.description,value.button).run();
  return adminJson({value});
}

const announcementFields='id,title,body,status,updated_at AS updatedAt,published_at AS publishedAt';

async function publishedAnnouncements(db,room) {
  const {results}=await db.prepare(`SELECT id,title,body,published_at AS publishedAt FROM announcements
    WHERE room=? AND status='published' ORDER BY published_at DESC,id DESC`).bind(room).all();
  return results;
}

async function saveAnnouncement(db, room, input) {
  const {id,status,expectedUpdatedAt}=input;
  const title=typeof input.title==='string' ? input.title.trim() : '';
  const body=typeof input.body==='string' ? input.body.trim() : '';
  if (typeof id!=='string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      !title || title.length>80 || !body || body.length>2000 || !['draft','published'].includes(status) ||
      (expectedUpdatedAt!==undefined && !Number.isSafeInteger(expectedUpdatedAt)))
    return adminError('invalid_request',400);
  const now=Date.now();
  const item=await db.prepare(`INSERT INTO announcements(room,id,title,body,status,updated_at,published_at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(room,id) DO UPDATE SET
      title=excluded.title,body=excluded.body,status=excluded.status,
      updated_at=CASE WHEN title=excluded.title AND body=excluded.body AND status=excluded.status
                      THEN updated_at ELSE max(updated_at+1,excluded.updated_at) END,
      published_at=CASE WHEN excluded.status='published' THEN COALESCE(published_at,max(updated_at+1,excluded.published_at)) END
    WHERE updated_at=COALESCE(?,updated_at) OR (title=excluded.title AND body=excluded.body AND status=excluded.status)
    RETURNING ${announcementFields}`)
    .bind(room,id.toLowerCase(),title,body,status,now,status==='published'?now:null,expectedUpdatedAt??null).first();
  return item ? adminJson({item}) : adminError('announcement_changed',409);
}

async function changeRoster(db, room, input) {
  const {operation,items}=input;
  if (!Array.isArray(items) || !items.length || !['enable','disable','remove','names'].includes(operation))
    return adminError('invalid_request',400);
  const targets=[];
  for (const item of items) {
    const number=normalizedNumber(item?.number);
    if (!number || typeof item.id!=='string' || !/^[a-f0-9]{64}$/.test(item.id)) return adminError('invalid_request',400);
    const name=typeof item.realName==='string' ? item.realName.trim() : null;
    if (operation==='names' && (name===null || name.length>40)) return adminError('invalid_request',400);
    targets.push([item.id,number,name||null]);
  }
  const update={
    enable:'active=1', disable:'active=0', remove:'active=0,removed=1,real_name=NULL,display_name=NULL',
    names: input.onlyMissing ? 'real_name=COALESCE(real_name,matched.name)' : 'real_name=matched.name'
  }[operation];
  const result=await db.prepare(`WITH matched AS MATERIALIZED (
    SELECT r.student,json_extract(j.value,'$[2]') AS name FROM json_each(?) j JOIN roster r
    ON r.student=json_extract(j.value,'$[0]') AND r.number=json_extract(j.value,'$[1]')
    WHERE r.room=? AND r.removed=0
  ) UPDATE roster SET ${update} FROM matched WHERE roster.room=? AND roster.student=matched.student
    AND (SELECT count(DISTINCT student) FROM matched)=?`).bind(JSON.stringify(targets),room,room,targets.length).run();
  return result.meta.changes===targets.length ? adminJson({ok:true,count:targets.length}) : adminError('number_changed',409);
}

async function hydrate(db, room, input) {
  if (typeof input.roomToken!=='string' || await hash(input.roomToken)!==room ||
      !Array.isArray(input.numbers) || !input.numbers.length || input.numbers.length>500)
    return adminError('invalid_request',400);
  const numbers = [...new Set(input.numbers.map(normalizedNumber))];
  if (numbers.includes(null)) return adminError('invalid_number',400);
  const pairs=await Promise.all(numbers.map(async number=>[await hash('student-v1:'+input.roomToken+':'+number),number]));
  const result=await db.batch([
    db.prepare('INSERT INTO admin_rooms(room,token) VALUES (?,?) ON CONFLICT(room) DO NOTHING').bind(room,input.roomToken),
    db.prepare(`WITH input AS (
      SELECT json_extract(value,'$[0]') AS digest,json_extract(value,'$[1]') AS number FROM json_each(?)
    ) UPDATE roster SET number=input.number FROM input WHERE room=? AND roster.number IS NULL
    AND COALESCE(roster.lookup,roster.student)=input.digest`).bind(JSON.stringify(pairs),room),
    db.prepare('SELECT count(*) AS total,count(number) AS mapped FROM roster WHERE room=?').bind(room)
  ]);
  const {total,mapped}=result[2].results[0];
  return adminJson({ok:true,total,mapped,unmapped:total-mapped});
}

async function checkAdminBearer(request, db) {
  const bearer=request.headers.get('Authorization')?.match(/^Bearer (\d{6}|[A-Za-z0-9_-]{40,128})$/i);
  if (!bearer) return adminError('unauthorized',401);
  const valid=await hash(bearer[1])===adminVerifier;
  if (bearer[1].length===6) {
    const period=Math.floor(Date.now()/600000);
    const client=await hash('pin:'+ (request.headers.get('CF-Connecting-IP') || 'shared'));
    const blocked=await db.prepare('SELECT 1 FROM admin_pin_failures WHERE period=? AND client=? AND failures>=6')
      .bind(period,client).first();
    if (blocked) return adminError('too_many_attempts',429);
    if (!valid) {
      await db.batch([
        db.prepare('DELETE FROM admin_pin_failures WHERE period < ?').bind(period),
        db.prepare(`INSERT INTO admin_pin_failures(period,client,failures) VALUES (?,?,1)
          ON CONFLICT(period,client) DO UPDATE SET failures=min(failures+1,6)`).bind(period,client)
      ]);
    }
  }
  return valid ? null : adminError('unauthorized',401);
}

const deviceLifetime=30*24*60*60;
const deviceCookieName='__Secure-ds_admin_device';
const deviceDigest=token=>hash('admin-device-v1:'+adminVerifier+':'+token);

function deviceResponse(token, seconds) {
  const response=adminJson({ok:true});
  response.headers.set('Set-Cookie',deviceCookieName+'='+token+'; Path=/ds-class-scores/admin; Max-Age='+seconds+'; Secure; HttpOnly; SameSite=Strict');
  return response;
}

async function rememberAdmin(db, oldDigest) {
  const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
  const now=Date.now();
  await db.batch([
    db.prepare('DELETE FROM admin_devices WHERE expires_at<=? OR digest=?').bind(now,oldDigest),
    db.prepare('INSERT INTO admin_devices(digest,expires_at) VALUES(?,?)').bind(await deviceDigest(token),now+deviceLifetime*1000)
  ]);
  return deviceResponse(token,deviceLifetime);
}

async function manage(request, db) {
  if (request.method!=='POST') return adminError('method',405);
  if (!/^[\da-f]{64}$/.test(adminVerifier)) return adminError('admin_unavailable',503);
  const hasBearer=request.headers.has('Authorization');
  if (hasBearer) {
    const error=await checkAdminBearer(request,db);
    if (error) return error;
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json')
    return adminError('invalid_request',415);
  const origin=request.headers.get('Origin');
  if (origin && origin!==new URL(request.url).origin && origin!=='https://chasulu.w7s.cloud') return adminError('origin',403);
  if (request.headers.get('Sec-Fetch-Site')==='cross-site') return adminError('origin',403);
  const raw=await request.text();
  if (raw.length>128000) return adminError('size',413);
  let input;
  try {input=JSON.parse(raw);} catch {return adminError('invalid_request',400);}
  const room=input?.board==='class'?allowedRooms[0]:input?.board==='qa'?allowedRooms[1]:null;
  if (!room) return adminError('invalid_request',400);

  if (!hasBearer || input.action==='deviceLogin' || input.action==='deviceLogout') {
    const cookie=request.headers.get('Cookie')?.split(';').map(part=>part.trim()).find(part=>part.startsWith(deviceCookieName+'='));
    const token=cookie?.slice(deviceCookieName.length+1);
    const digest=token && /^[a-f0-9]{64}$/.test(token) ? await deviceDigest(token) : null;
    if (input.action==='deviceLogout') {
      if (digest) await db.prepare('DELETE FROM admin_devices WHERE digest=?').bind(digest).run();
      return deviceResponse('',0);
    }
    if (input.action==='deviceLogin') return hasBearer ? rememberAdmin(db,digest) : adminError('unauthorized',401);
    if (!digest || !await db.prepare('SELECT 1 FROM admin_devices WHERE digest=? AND expires_at>?').bind(digest,Date.now()).first())
      return adminError('unauthorized',401);
  }

  if (input.action==='loginCopyGet') return adminJson(await readLoginCopy(db,room));
  if (input.action==='traffic') return trafficReport(db,room,input.scope);
  if (input.action==='loginCopySave') return saveLoginCopy(db,room,input.value);
  if (input.action==='announcementList') {
    const {results}=await db.prepare(`SELECT ${announcementFields} FROM announcements
      WHERE room=? ORDER BY updated_at DESC,id DESC`).bind(room).all();
    return adminJson({items:results});
  }
  if (input.action==='announcementSave') return saveAnnouncement(db,room,input);
  if (input.action==='hydrate') return hydrate(db,room,input);
  if (input.action==='changeRoster') return changeRoster(db,room,input);
  if (input.action==='list') {
    const {results}=await db.prepare(`SELECT r.student AS id,r.number,r.active,r.real_name AS realName,r.display_name AS displayName,p.nickname AS submittedName,
      COALESCE(r.display_name,p.nickname) AS name,p.total,p.pending,
      ROW_NUMBER() OVER (ORDER BY p.ended,r.student) AS tieOrder,
      CASE WHEN a.student IS NOT NULL THEN json_object(
        'status',CASE WHEN a.ended IS NULL THEN 'working' WHEN a.pending>0 THEN 'pending' ELSE 'graded' END,
        'started',json_extract(a.progress,'$.started'),'updated',json_extract(a.progress,'$.updated'),
        'ended',a.ended,'pending',a.pending,'total',a.total,'scores',json(a.scores),
        'groups',json_extract(a.progress,'$.groups'),'outcomes',json_extract(a.progress,'$.outcomes')
      ) END AS latest
      FROM roster r LEFT JOIN best_papers p ON p.room=r.room AND p.student=r.student
      LEFT JOIN latest_papers a ON a.room=r.room AND a.student=r.student
      WHERE r.room=? AND r.removed=0 ORDER BY r.number IS NULL,r.number`).bind(room).all();
    return adminJson({rows:results.map(row=>({...row,active:!!row.active,latest:JSON.parse(row.latest)})),
      unmapped:results.filter(r=>r.number===null).length});
  }
  const number=normalizedNumber(input.number);
  if (!number) return adminError('invalid_number',400);
  let statement;
  if (input.action==='add' || input.action==='rename') {
    const target=input.action==='add'?number:normalizedNumber(input.newNumber);
    if (!target) return adminError('invalid_number',400);
    const settings=await db.prepare('SELECT token FROM admin_rooms WHERE room=?').bind(room).first();
    if (!settings) return adminError('roster_unready',409);
    const lookup=await hash('student-v1:'+settings.token+':'+target);
    if (input.action==='add') {
      const key=await hash(crypto.randomUUID());
      const name=input.realName ?? '';
      if (typeof name!=='string' || name.trim().length>40) return adminError('invalid_request',400);
      statement=db.prepare(`INSERT OR IGNORE INTO roster(room,student,lookup,number,real_name) VALUES (?,?,?,?,?)
        ON CONFLICT(room,number) DO UPDATE SET removed=0,active=1,real_name=excluded.real_name WHERE roster.removed=1`)
        .bind(room,key,lookup,number,name.trim()||null);
    } else {
      statement=db.prepare('UPDATE OR IGNORE roster SET number=?,lookup=? WHERE room=? AND number=? AND removed=0')
        .bind(target,lookup,room,number);
    }
  } else if (input.action==='setActive' && typeof input.active==='boolean') {
    statement=db.prepare('UPDATE roster SET active=? WHERE room=? AND number=? AND removed=0').bind(+input.active,room,number);
  } else if (input.action==='setDisplayName' && typeof input.displayName==='string') {
    const displayName=input.displayName.normalize('NFKC').trim().replace(/\s+/gu,' ');
    if (displayName.length>40) return adminError('invalid_request',400);
    statement=db.prepare('UPDATE roster SET display_name=? WHERE room=? AND number=? AND removed=0').bind(displayName||null,room,number);
  } else {
    return adminError('invalid_request',400);
  }
  const result=await statement.run();
  if (result.meta.changes) return adminJson({ok:true});
  if (input.action==='add' || (input.action==='rename' && await db.prepare('SELECT 1 FROM roster WHERE room=? AND number=?').bind(room,number).first()))
    return adminError('duplicate_number',409);
  return adminError('not_found',404);
}
const bestScores = `SELECT r.student AS participant, COALESCE(r.display_name,p.nickname) AS nickname,
  COALESCE(substr(r.number,max(2,length(r.number)-3)),s.suffix) AS suffix,
  p.scores,p.total,p.pending,p.ended
  FROM roster r JOIN best_papers p ON p.room=r.room AND p.student=r.student
  JOIN students s ON s.room=r.room AND s.student=r.student
  WHERE r.room=? AND r.active=1 AND r.removed=0 ORDER BY (p.pending=0) DESC,p.total DESC,p.ended,r.student`;

// The stable student key owns papers. Only the lookup digest changes when an admin corrects a number.
const listedEntry = 'SELECT student FROM roster WHERE room=? AND active=1 AND removed=0 AND COALESCE(lookup,student)=?';
const membership = `EXISTS(SELECT 1 FROM roster WHERE room=?) AS ready,
  (${listedEntry}) AS listed`;

function rosterError({ready, listed}) {
  if (!ready) return json({error:'roster_unavailable'},503);
  if (!listed) return json({error:'student_not_listed'},403);
  return null;
}

async function studentIdentity(input) {
  const number = normalizedNumber(input.studentNumber);
  if (!number) return null;
  const student = await hash('student-v1:'+input.room+':'+number);
  return {student,suffix:number.slice(Math.max(1, number.length-4))};
}

// Question IDs and points for version 1 of the shared practice bank.
const practiceMaxPoints = new Map(Object.entries({
  1: "BH001 BH002 BH003 BH004 BH005 BH006 BH007 BH008 BH011 BH013 BH014 BH015 BH016 BH017 BH018 BH019 BH020 BH021 BH022 BH023 BH024 BH025 BH026 BH027 BH028 BH029 BH031 BH032 BH033 BH034 BH035 BH036 BH037 BH038 BH039 BH040 BH041 BH042 BH043 BH044 BH045 BH047 BH048 BH049 BH051 BH052 BH053 BH057 BH059 BH060 BH061 BH062 BH063 BH064 BH065 BH066 BH067 BH068 BH072 BH073 BH074 BH082 BH083 BH084 BH085 BH086 BH087 BH088 BH089 BH090 BH091 BH092 BH094 BH095 BH096 BH097 BH101 BH102 BH103 BH104 BH105 BH106 BH109 BH110 BD001 BD002 BD006 BD007 BD008 BD009 BD010 BD011 BD012 BD013 BD014 BD015 BD016 BD017 BD019 BD020",
  2: "BH009 BH046 BH050 BH054 BH058 BH100 BH107 BH108 BW052 BD003",
  3: "BH010 BH012 BW076 BD004 BD021",
  4: "BH069 BH071 BH076 BH077 BH079 BH081 BH098 BW072 BW074 BW075 BD005 BD022 BD023 BD024",
  6: "BP001 BP002 BP003 BP004",
  7: "BH078",
  9: "BH075 BH080 BH099 BW077 BD018"
}).flatMap(([points,ids])=>
  ids.split(' ').map(id=>[id,Number(points)])));

const sourcePaperSectionMax = {"ds1127":[10,15,21,29],"c1129":[10,15,23,28],"ds1129":[10,15,21,32]};

function practiceMaximum(paper) {
  const match=typeof paper==='string' && /^v2\.([a-z0-9]+)\.(all|[1-9]\d*)$/.exec(paper);
  if (match) {
    const sections=sourcePaperSectionMax[match[1]];
    if (!Array.isArray(sections)) return null;
    return match[2]==='all' ? sections.reduce((total,points)=>total+points,0) : sections[Number(match[2])-1] ?? null;
  }
  const ids=typeof paper==='string' ? paper.split('.') : [];
  if (ids.shift()!=='v1' || !ids.length || ids.length>40 || new Set(ids).size!==ids.length ||
      ids.some(id=>!practiceMaxPoints.has(id))) return null;
  return ids.reduce((sum,id)=>sum+practiceMaxPoints.get(id),0);
}

async function practiceComparison(db,room,input) {
  const {action,paper}=input;
  const maximum=practiceMaximum(paper);
  if (maximum===null) return json({error:'practice_paper'},400);
  const identity=await studentIdentity(input);
  if (!identity) return json({error:'identity'},400);
  const record=action==='practiceScore'
    ? await db.prepare(`WITH member AS (SELECT ${membership})
        SELECT member.*,p.revision FROM member LEFT JOIN practice_scores p
        ON p.room=? AND p.paper=? AND p.student=member.listed AND p.attempt=?`)
        .bind(room,room,identity.student,room,paper,typeof input.attempt==='string'?input.attempt:'').first()
    : await db.prepare('SELECT '+membership).bind(room,room,identity.student).first();
  const error=rosterError(record);
  if (error) return error;
  if (action==='practiceScore') {
    const {attempt,revision,score,pending,ended}=input;
    const name=typeof input.name==='string' ? input.name.trim() : '';
    if (typeof attempt!=='string' || !/^[a-z0-9-]{5,65}$/.test(attempt) ||
        !Number.isSafeInteger(revision) || revision<1 || !Number.isFinite(score) || score<0 || score>maximum ||
        typeof pending!=='boolean' || !Number.isSafeInteger(ended) || ended<1 || ended>Date.now()+86400000 ||
        name.length>40) return json({error:'score'},400);
    if (record.revision>=revision) return json({ok:true});
    await db.prepare(`INSERT INTO practice_scores(room,paper,student,attempt,revision,nickname,score,pending,ended)
      SELECT ?,?,student,?,?,?,?,?,? FROM (${listedEntry}) WHERE true
      ON CONFLICT(room,paper,student,attempt) DO UPDATE SET revision=excluded.revision,nickname=excluded.nickname,
        score=excluded.score,pending=excluded.pending,ended=excluded.ended WHERE excluded.revision>practice_scores.revision`)
      .bind(room,paper,attempt,revision,name || '同学',score,+pending,ended,room,identity.student).run();
    return json({ok:true});
  }
  const {results}=await db.prepare(`WITH best AS (
    SELECT s.student,r.number,COALESCE(r.display_name,s.nickname) AS name,s.score,s.ended,
      row_number() OVER(PARTITION BY s.student ORDER BY s.score DESC,s.ended,s.attempt) AS choice
    FROM practice_scores s JOIN roster r ON r.room=s.room AND r.student=s.student
    WHERE s.room=? AND s.paper=? AND s.pending=0 AND r.active=1 AND r.removed=0)
    SELECT name,substr(number,max(2,length(number)-3)) AS suffix,score,student=? AS mine,
      rank() OVER(ORDER BY score DESC) AS place FROM best WHERE choice=1 ORDER BY score DESC,ended,student`)
    .bind(room,paper,record.listed).all();
  return json({maximum,rows:results});
}

const examPages = ['tf','mc','fill','code','essay','overview','history','ranking','submissions','result','review'];
const visitPages = ['login','home','bank','catalog',...examPages,...examPages.map(page=>'bank-'+page),'bank-bankScores'];
const visitIdPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const acknowledgedVisits=new Map();
function acknowledgeVisit(key,seq) {
  if (acknowledgedVisits.has(key)) seq=Math.max(seq,acknowledgedVisits.get(key));
  else if (acknowledgedVisits.size>=2000) acknowledgedVisits.delete(acknowledgedVisits.keys().next().value);
  acknowledgedVisits.set(key,seq);
}
async function recordVisit(db, room, input) {
  const {visit,seq,source,page,visible}=input;
  if (typeof visit!=='string' || !visitIdPattern.test(visit) ||
      !Number.isSafeInteger(seq) || seq<1 || !['web','file'].includes(source) ||
      !visitPages.includes(page) || typeof visible!=='boolean') return json({error:'visit'},400);
  const now=Date.now();
  const identity=page==='login' ? null : await studentIdentity(input);
  if (page!=='login' && !identity) return json({error:'identity'},400);
  const visitKey=room+':'+visit;
  const previousKey=input.previousVisit!==visit && visitIdPattern.test(input.previousVisit) ? room+':'+input.previousVisit : null;
  const closePrevious=previousKey && acknowledgedVisits.get(previousKey)!==Number.MAX_SAFE_INTEGER;
  if (!closePrevious && acknowledgedVisits.get(visitKey)>=seq) return json({ok:true});
  // A page load owns one row, even when its login request and presence updates arrive out of order.
  const who=identity ? listedEntry : 'SELECT NULL AS student';
  const bindings=identity ? [room,identity.student] : [];
  const update=db.prepare(`WITH who AS (${who})
    INSERT INTO frontend_visits(room,visit,student,source,page,opened_at,entered_at,seen_at,visible,seq)
    SELECT ?,?,who.student,?,?,?,CASE WHEN who.student IS NOT NULL THEN ? END,?,?,? FROM who WHERE true
    ON CONFLICT(room,visit) DO UPDATE SET student=excluded.student,page=excluded.page,
      entered_at=COALESCE(frontend_visits.entered_at,excluded.entered_at),seen_at=excluded.seen_at,
      visible=excluded.visible,seq=excluded.seq
    WHERE excluded.seq>frontend_visits.seq AND (frontend_visits.student IS NULL OR frontend_visits.student=excluded.student)`)
    .bind(...bindings,room,visit,source,page,now,now,now,+visible,seq);
  let saved;
  if (closePrevious) {
    // A reload replaces the old document even if its final beacon was lost.
    const [current,previous]=await db.batch([update,db.prepare('UPDATE frontend_visits SET visible=0,seq=? WHERE room=? AND visit=? AND seq<?')
      .bind(Number.MAX_SAFE_INTEGER,room,input.previousVisit,Number.MAX_SAFE_INTEGER)]);
    saved=current;
    if (previous.meta.changes) acknowledgeVisit(previousKey,Number.MAX_SAFE_INTEGER);
  } else saved=await update.run();
  if (saved.meta.changes) acknowledgeVisit(visitKey,seq);
  return json({ok:true});
}

async function trafficReport(db,room,scope) {
  const now=Date.now(), day=86400000, offset=8*3600000;
  const today=Math.floor((now+offset)/day)*day-offset, onlineSince=now-120000;
  const queries=[
    db.prepare('SELECT count(*) AS totalViews,count(CASE WHEN opened_at>=? THEN 1 END) AS todayViews FROM frontend_visits WHERE room=?').bind(today,room),
    db.prepare('SELECT count(DISTINCT student) AS todayStudents FROM frontend_visits WHERE room=? AND entered_at>=?').bind(room,today),
    db.prepare(`SELECT count(DISTINCT CASE WHEN r.active=1 AND r.removed=0 THEN v.student END) AS onlineStudents,
      count(CASE WHEN v.student IS NULL THEN 1 END) AS onlineGuests FROM frontend_visits v
      LEFT JOIN roster r ON r.room=v.room AND r.student=v.student
      WHERE v.room=? AND v.visible=1 AND v.seen_at>=?`).bind(room,onlineSince)
  ];
  if (scope!=='summary') {
    const onlineOnly=scope==='online';
    queries.push(db.prepare(`SELECT r.number,r.real_name AS realName,v.student IS NOT NULL AS identified,v.source,v.page,
      v.opened_at AS openedAt,v.seen_at AS seenAt,
      (v.visible=1 AND v.seen_at>=? AND (v.student IS NULL OR r.active=1)) AS online
      FROM frontend_visits v LEFT JOIN roster r ON r.room=v.room AND r.student=v.student AND r.removed=0
      WHERE v.room=? ${onlineOnly ? 'AND v.visible=1 AND v.seen_at>=? AND (v.student IS NULL OR r.active=1) ORDER BY v.seen_at DESC' : 'ORDER BY v.opened_at DESC,v.visit DESC LIMIT 50'}`)
      .bind(onlineSince,room,...(onlineOnly ? [onlineSince] : [])));
  }
  const [counts,visitors,online,recent]=await db.batch(queries);
  return adminJson({asOf:now,...counts.results[0],...visitors.results[0],...online.results[0],recent:recent?.results});
}

function paperProgress(input) {
  const {started, progress} = input;
  const {updated,groups,outcomes} = progress || {};
  if (!Number.isSafeInteger(started) || started<=0 || !Number.isSafeInteger(updated) ||
      updated<started || updated>Date.now()+86400000 || !Array.isArray(groups) || groups.length!==caps.length) return null;
  const count=value=>Number.isSafeInteger(value) && value>=0;
  const clean=[];
  let questions=0;
  for (const group of groups) {
    const {total,answered,partial}=group || {};
    if (![total,answered,partial].every(count) || answered+partial>total) return null;
    questions+=total;
    clean.push({total,answered,partial});
  }
  if (!Number.isSafeInteger(questions) || !questions) return null;
  const snapshot={started,updated,groups:clean};
  if (outcomes!==undefined) {
    if (input.action!=='publish' || !outcomes) return null;
    const {correct,partScore,incorrect,pending,blank}=outcomes;
    const counts=[correct,partScore,incorrect,pending,blank];
    if (!counts.every(count) || counts.reduce((a,b)=>a+b,0)!==questions || pending!==input.pending) return null;
    snapshot.outcomes={correct,partScore,incorrect,pending,blank};
  }
  return JSON.stringify(snapshot);
}

async function recordDraft(db, room, input, device, progress) {
  const identity=await studentIdentity(input);
  if (!identity) return json({error:'identity'},400);
  const {student}=identity, {paper,revision}=input;
  const completed='SELECT student FROM attempts WHERE room=? AND participant=? AND paper=? AND student IS NOT NULL';
  const saved=await db.prepare(`SELECT ${membership},
    (SELECT student FROM paper_drafts WHERE room=? AND participant=? AND paper=? AND revision>=?) AS draft,
    (${completed}) AS finished`)
    .bind(room,room,student,room,device,paper,revision,room,device,paper).first();
  const denied=rosterError(saved);
  if (denied) return denied;
  const alreadyBound=saved.finished || saved.draft;
  if (alreadyBound) return alreadyBound===saved.listed ? json({participant:saved.listed,rosterVerified:true}) : json({error:'paper_bound'},409);
  const [,check]=await db.batch([
    db.prepare(`INSERT INTO paper_drafts(room,participant,paper,student,revision,progress)
      SELECT ?,?,?,student,?,? FROM (${listedEntry}) WHERE NOT EXISTS (${completed})
      ON CONFLICT(room,participant,paper) DO UPDATE SET
        student=excluded.student,revision=excluded.revision,progress=excluded.progress
      WHERE excluded.revision>paper_drafts.revision`)
      .bind(room,device,paper,revision,progress,room,student,room,device,paper),
    db.prepare(`SELECT ${membership}, COALESCE((${completed}),
      (SELECT student FROM paper_drafts WHERE room=? AND participant=? AND paper=?)) AS bound`)
      .bind(room,room,student,room,device,paper,room,device,paper)
  ]);
  const record=check.results[0];
  return rosterError(record) || (record.bound!==record.listed ? json({error:'paper_bound'},409) :
    json({participant:record.listed,rosterVerified:true}));
}

async function publishStudent(db, room, input, device, total, progress) {
  const identity = await studentIdentity(input);
  const name = (typeof input.name==='string' ? input.name.normalize('NFKC').trim().replace(/\s+/gu,' ') : '') || '同学';
  if (!identity || name.length>40) return json({error:'identity'},400);
  const {student,suffix} = identity;
  const {paper,revision,scores,pending,ended} = input;
  const existing=await db.prepare(`WITH member AS (SELECT ${membership})
    SELECT member.*,a.student AS owner,a.revision,
      EXISTS(SELECT 1 FROM roster r WHERE r.room=a.room AND r.student=a.student) AS listedOwner,
      EXISTS(SELECT 1 FROM students WHERE room=? AND student=member.listed) AS known,
      EXISTS(SELECT 1 FROM paper_drafts WHERE room=? AND participant=? AND paper=?) AS draft
    FROM member LEFT JOIN attempts a ON a.room=? AND a.participant=? AND a.paper=?`)
    .bind(room,room,student,room,room,device,paper,room,device,paper).first();
  const denied=rosterError(existing);
  if (denied) return denied;
  if (existing.listedOwner && existing.owner!==existing.listed) return json({error:'paper_bound'},409);
  if (existing.listed===existing.owner && existing.revision>=revision) return json({participant:existing.listed,rosterVerified:true});
  const statements = [];
  if (!existing.known) {
    statements.push(db.prepare(`INSERT INTO students(room,student,name,name_key,suffix)
      SELECT ?,student,'','',? FROM (${listedEntry}) WHERE 1
      ON CONFLICT(room,student) DO NOTHING`).bind(room,suffix,room,student));
  }
  // Claim an anonymous or unlisted paper atomically. A late claim keeps the newer saved score.
  statements.push(db.prepare(`INSERT INTO attempts(room,participant,paper,revision,nickname,scores,total,pending,ended,progress,student)
      SELECT ?,?,?,?,?,?,?,?,?,?,student FROM (${listedEntry}) WHERE 1
      ON CONFLICT(room,participant,paper) DO UPDATE SET
        student=excluded.student,nickname=excluded.nickname,(revision,scores,total,pending,progress)=(
          SELECT excluded.revision,excluded.scores,excluded.total,excluded.pending,
            COALESCE(excluded.progress,json_remove(attempts.progress,'$.outcomes')) WHERE excluded.revision>attempts.revision
          UNION ALL SELECT attempts.revision,attempts.scores,attempts.total,attempts.pending,attempts.progress WHERE excluded.revision<=attempts.revision)
      WHERE (attempts.student=excluded.student AND attempts.revision<excluded.revision)
        OR NOT EXISTS (SELECT 1 FROM roster r WHERE r.room=attempts.room AND r.student=attempts.student)`)
      .bind(room,device,paper,revision,name,JSON.stringify(scores),total,pending,ended,progress,room,student));
  // A first publication must also catch any draft saved after the preflight read.
  if (!existing.owner || existing.draft) {
    statements.push(db.prepare(`DELETE FROM paper_drafts WHERE room=? AND participant=? AND paper=?
      AND EXISTS (SELECT 1 FROM attempts a WHERE a.room=paper_drafts.room
        AND a.participant=paper_drafts.participant AND a.paper=paper_drafts.paper AND a.student IS NOT NULL)`)
      .bind(room,device,paper));
  }
  statements.push(db.prepare(`SELECT ${membership},
      (SELECT student FROM attempts WHERE room=? AND participant=? AND paper=?) AS bound`)
      .bind(room,room,student,room,device,paper));
  const result = await db.batch(statements);
  const record = result.at(-1).results[0];
  const error = rosterError(record);
  if (error) return error;
  if (record.bound!==record.listed) return json({error:'paper_bound'},409);
  return json({participant:record.listed,rosterVerified:true});
}

async function ranking(request, env) {
  const raw = await request.text();
  if (raw.length > 1800) return json({error:'size'}, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return json({error:'json'}, 400); }
  if (typeof input?.room !== 'string') return json({error:'room'}, 403);
  const room = await hash(input.room);
  if (!allowedRooms.includes(room) || (input.action === 'enter' && room !== allowedRooms[0])) return json({error:'room'}, 403);
  if (input.action==='visit') return recordVisit(env.DB,room,input);
  if (input.action==='practiceScore' || input.action==='practiceBoard') return practiceComparison(env.DB,room,input);
  if (input.action === 'checkStudent' || input.action === 'enter') {
    const identity = await studentIdentity(input);
    if (!identity) return json({error:'identity'},400);
    const record = await env.DB.prepare('SELECT '+membership).bind(room,room,identity.student).first();
    const error = rosterError(record);
    if (error) return error;
    if (input.action === 'checkStudent') return json({rosterVerified:true});
    if (examContentKey.length !== 43) return json({error:'entry_unavailable'},503);
    const announcements=await publishedAnnouncements(env.DB,room);
    return json({rosterVerified:true,participant:record.listed,contentKey:examContentKey,announcements});
  }
  if (input.action === 'list' || input.action === 'standings') {
    const { results } = await env.DB.prepare(bestScores).bind(room).all();
    return json({rows: results.map(row => ({...row, scores:JSON.parse(row.scores)}))});
  }
  if (!['submit','publish','progress'].includes(input.action)) return json({error:'action'}, 400);
  const {key, paper, revision, nickname, scores, pending, ended} = input;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) ||
      typeof paper !== 'string' || !/^[a-z0-9-]{5,65}$/.test(paper) ||
      !Number.isSafeInteger(revision) || revision < 1) return json({error:input.action==='progress'?'progress':'score'},400);
  const participant = await hash(key);
  let progress=null;
  if (input.action==='progress' || (input.action==='publish' && input.progress!==undefined)) {
    progress=paperProgress(input);
    if (!progress) return json({error:'progress'},400);
    if (input.action==='progress') return recordDraft(env.DB,room,input,participant,progress);
  }
  if ((input.action==='submit' && (typeof nickname !== 'string' || !nickname.trim() || nickname.length > 24)) ||
      !Array.isArray(scores) || scores.length !== caps.length ||
      !scores.every((n,i) => Number.isFinite(n) && n >= 0 && n <= caps[i]) ||
      !Number.isInteger(pending) || pending < 0 || pending > 8 ||
      !Number.isSafeInteger(ended) || ended < 1 || ended > Date.now() + 86400000)
    return json({error:'score'}, 400);
  const total = Math.round(scores.reduce((a,b) => a+b, 0) * 100) / 100;
  if (input.action==='publish') return publishStudent(env.DB, room, input, participant, total, progress);
  const saved=await env.DB.prepare('SELECT revision,student FROM attempts WHERE room=? AND participant=? AND paper=?')
    .bind(room,participant,paper).first();
  if (saved && (saved.student || saved.revision>=revision)) return json({participant});
  await env.DB.prepare(`INSERT INTO attempts (room,participant,paper,revision,nickname,scores,total,pending,ended)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(room,participant,paper) DO UPDATE SET
    revision=excluded.revision,nickname=excluded.nickname,scores=excluded.scores,total=excluded.total,pending=excluded.pending
    WHERE attempts.student IS NULL AND excluded.revision > attempts.revision`).bind(room,participant,paper,revision,
      nickname.trim(),JSON.stringify(scores),total,pending,ended).run();
  return json({participant});
}

export default {
  async fetch(request, env) {
    const path=new URL(request.url).pathname.replace(/\/$/,'');
    if (isDualPath(path)) return handleDual(request,env,{room:allowedRooms[0],verifyTeacher:checkAdminBearer,assets:loadClassroomAsset});
    if (path.endsWith('/admin/api')) return manage(request,env.DB);
    if (path.endsWith('/admin') && request.method==='GET') return new Response(adminPage,{headers:{
      ...privateHeaders,'Content-Type':'text/html; charset=utf-8','X-Frame-Options':'DENY',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    }});
    let response;
    if (request.method==='GET' && path.endsWith('/api/login-copy')) {
      response=json(await readLoginCopy(env.DB,allowedRooms[0]));
    } else if (request.method==='GET' && path.endsWith('/api/announcements')) {
      response=json({items:await publishedAnnouncements(env.DB,allowedRooms[0])});
    } else if (request.method==='POST' && path.endsWith('/api/ranking')) {
      response=await ranking(request,env);
    } else {
      return json({error:'route'},404);
    }
    response.headers.set('Vary','Origin');
    if (request.headers.get('Origin') === 'null') response.headers.set('Access-Control-Allow-Origin','null');
    return response;
  }
};
