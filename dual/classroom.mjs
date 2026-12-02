// Class identity is the original room's stable roster ID. Public responses never expose the roster or a full number to other students.
const courses={oop:'面向对象的程序设计',ds:'数据结构'};
const day=86400000;
const cookieName='__Secure-dual_teacher', cookiePath='/ds-class-scores/dual/';
const presence=new Map();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const token=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const json=(data,headers={})=>Response.json(data,{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const all=async statement=>(await statement.all()).results;
function string(s,limit,optional=false) {
  if(typeof s!=='string' || s.length>limit || (!optional&&!s.trim()))fail('文字格式或长度有误。');
  return s.trim();
}
function number(s) {
  const n=string(s,32).normalize('NFKC').toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(n))fail('学号格式有误。');
  return n;
}
function course(s) {if(!Object.hasOwn(courses,s))fail('请选择科目。');return s;}
function amount(n,max,integer=true) {
  if(!Number.isFinite(n)||n<0||n>max||(integer&&!Number.isSafeInteger(n)))fail('成绩或进度格式有误。');
  return n;
}
function bearer(req) {return req.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1];}
function cookie(req,key) {
  const raw=req.headers.get('Cookie')||'';
  return raw.split(';').map(v=>v.trim()).find(v=>v.startsWith(key+'='))?.slice(key.length+1);
}
const teacherCookie=(value,remember)=>cookieName+'='+value+'; Path='+cookiePath+'; HttpOnly; Secure; SameSite=Strict'+(remember?'; Max-Age='+(value?30*86400:0):'');
const numberSQL="COALESCE(r.number,n.number)";
const displaySQL=`COALESCE(NULLIF(r.display_name,''),NULLIF(n.name,''),'同学'||substr(COALESCE(${numberSQL},''),max(2,length(COALESCE(${numberSQL},''))-3)))`;
const roomCredential=(db,room)=>db.prepare('SELECT token FROM admin_rooms WHERE room=? UNION ALL SELECT token FROM dual_room_tokens WHERE room=? LIMIT 1').bind(room,room).first();
export async function requestIdentity(req,env,legacy={}) {
  const byHeader=bearer(req),t=byHeader||cookie(req,'__Secure-dual_student');
  if(!t)fail('请先用班级学号登录。',401);
  const lookup=byHeader?'t.digest=?':'t.managed_ok=1 AND t.digest=(SELECT parent FROM dual_managed_sessions WHERE digest=? AND expires>?)';
  const now=Date.now(), args=[await digest(t),...(byHeader?[]:[now]),now];
  const who=await env.DB.prepare(`SELECT t.digest AS session,t.uid,t.room,t.number AS student,${displaySQL} AS name
    FROM dual_sessions t JOIN roster r ON r.room=t.room AND r.student=t.uid
    LEFT JOIN dual_nicknames n ON n.room=t.room AND n.uid=t.uid
    WHERE ${lookup} AND t.expires>? AND r.active=1 AND r.removed=0 AND (r.number IS NULL OR r.number=t.number)`)
    .bind(...args).first();
  const room=env.DUAL_ROOM||legacy.room;
  if(!who || (room && room!==who.room))fail('学号登录已失效，请重新进入考场。',401);
  return who;
}
export async function issueManagedStudentCookie(env,who) {
  const key=token(),now=Date.now();
  const result=await env.DB.prepare(`INSERT INTO dual_managed_sessions(digest,parent,expires)
    SELECT ?,s.digest,s.expires FROM dual_sessions s JOIN roster r ON r.room=s.room AND r.student=s.uid
    WHERE s.digest=? AND s.room=? AND s.uid=? AND s.expires>? AND s.managed_ok=1 AND r.active=1 AND r.removed=0`)
    .bind(await digest(key),who.session||'',who.room,who.uid,now).run();
  if(!result.meta.changes)fail('请重新登录后进入试卷。',401);
  return '__Secure-dual_student='+key+'; Path='+cookiePath+'; HttpOnly; Secure; SameSite=Strict';
}
export async function requireTeacher(req,env,legacy={}) {
  const t=cookie(req,cookieName);
  if(!t)fail('请先登录教师管理台。',401);
  const teacher=await env.DB.prepare('SELECT room FROM dual_teachers WHERE digest=? AND expires>?').bind(await digest(t),Date.now()).first();
  const room=env.DUAL_ROOM||legacy.room;
  if(!teacher || (room && room!==teacher.room))fail('教师登录已失效。',401);
  return teacher;
}
async function studentLogin(db,room,input) {
  course(input.course);
  const student=number(input.student);const nick=string(input.name||'',40,true);
  let member=await db.prepare('SELECT student AS uid,display_name,number FROM roster WHERE room=? AND number=? AND removed=0 AND active=1').bind(room,student).first();
  if(!member) {
    const adminRoom=await roomCredential(db,room);
    if(adminRoom) member=await db.prepare('SELECT student AS uid,display_name,number FROM roster WHERE room=? AND number IS NULL AND COALESCE(lookup,student)=? AND removed=0 AND active=1')
      .bind(room,await digest('student-v1:'+adminRoom.token+':'+student)).first();
  }
  if(!member)fail('该学号未登记或已停用，请联系老师。',403);
  const current=await db.prepare('SELECT name,number FROM dual_nicknames WHERE room=? AND uid=?').bind(room,member.uid).first();
  const key=token(),statements=[db.prepare('INSERT INTO dual_sessions(digest,room,uid,number,expires) VALUES(?,?,?,?,?)').bind(await digest(key),room,member.uid,student,Date.now()+30*day)];
  if((nick && nick!==current?.name)||(!member.number && student!==current?.number)) {
    statements.push(db.prepare(`INSERT INTO dual_nicknames VALUES(?,?,?,?) ON CONFLICT(room,uid) DO UPDATE SET
      name=CASE WHEN excluded.name='' THEN dual_nicknames.name ELSE excluded.name END, number=excluded.number`).bind(room,member.uid,nick,student));
  }
  await db.batch(statements);
  return json({student,name:member.display_name||nick||current?.name||'同学'+student.slice(Math.max(1,student.length-4)),token:key});
}
async function config(db,room,code) {
  course(code);
  const row=await db.prepare('SELECT loginTitle,loginText,loginButton FROM dual_config WHERE room=? AND course=?').bind(room,code).first();
  const announcements=await all(db.prepare("SELECT id,title,body,updated FROM dual_notices WHERE room=? AND course IN (?,'all') AND published=1 ORDER BY updated DESC,id DESC").bind(room,code));
  return {...(row||{loginTitle:courses[code]+'练习考场',loginText:'输入班级学号进入，或选择匿名练习。',loginButton:'进入考场'}),enabled:true,announcements};
}
async function saveSummary(env,who,data,source) {
  const db=env.DB,code=course(data.course),id=string(data.id,300),paper=string(data.paper,4000);
  if(data.student && who.student!==data.student)fail('学号与答卷不一致。',403);
  const published=s=>s.toLowerCase().startsWith('published:');
  if(source==='managed'?(!published(id)||!published(paper)):(published(id)||published(paper)))fail('托管试卷须由批阅服务计分。',403);
  const mode=string(data.mode,40);if(!['practice','exam','bank'].includes(mode))fail('练习模式有误。');
  const label=string(data.label,180),total=amount(data.total,5000),answered=amount(data.answered,total);
  const started=amount(data.started,Number.MAX_SAFE_INTEGER),revision=amount(data.revision,Number.MAX_SAFE_INTEGER);
  const submitted=data.submitted===true?Date.now():amount(data.submitted||0,Number.MAX_SAFE_INTEGER),maxScore=amount(data.maxScore,1000000,false);
  const score=amount(data.score??0,maxScore,false),pending=amount(data.pending||0,total);
  if(data.detail!=null && typeof data.detail!=='object')fail('答题明细格式有误。');
  const detail=JSON.stringify(data.detail||[]);if(detail.length>100000)fail('作答摘要过长。');
  const where=[who.room,code,who.uid,source,id];
  const prev=await db.prepare('SELECT paper,mode,started,total,revision,submitted FROM dual_scores WHERE room=? AND course=? AND uid=? AND source=? AND id=?').bind(...where).first();
  if(prev) {
    if(prev.paper!==paper || prev.mode!==mode || prev.started!==started || prev.total!==total)fail('本次答卷与原试卷不一致。',409);
    if(prev.revision>=revision || (prev.submitted && !submitted))return {ok:true,revision:prev.revision};
  }
  await db.prepare(`INSERT INTO dual_scores VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(room,course,uid,source,id) DO UPDATE SET revision=excluded.revision,answered=excluded.answered,
      submitted=CASE WHEN dual_scores.submitted>0 THEN dual_scores.submitted ELSE excluded.submitted END,
      score=excluded.score,maxScore=excluded.maxScore,pending=excluded.pending,updated=excluded.updated,detail=excluded.detail
    WHERE dual_scores.revision<excluded.revision AND (dual_scores.submitted=0 OR excluded.submitted>0)
      AND dual_scores.paper=excluded.paper AND dual_scores.mode=excluded.mode AND dual_scores.total=excluded.total AND dual_scores.started=excluded.started`)
    .bind(...where,paper,mode,label,started,revision,answered,total,submitted,score,maxScore,pending,Date.now(),detail).run();
  return {ok:true,revision};
}
export const saveManagedSummary=(env,who,data)=>saveSummary(env,who,data,'managed');
async function ranking(db,room,code,paper,mode,owner) {
  const source=paper.toLowerCase().startsWith('published:')?'managed':'practice';
  const candidates=await all(db.prepare(`SELECT a.uid,${numberSQL} AS number,${displaySQL} AS name,a.score,a.maxScore,a.pending,a.submitted
    FROM dual_scores a JOIN roster r ON r.room=a.room AND r.student=a.uid AND r.removed=0 AND r.active=1
    LEFT JOIN dual_nicknames n ON n.room=a.room AND n.uid=a.uid
    WHERE a.room=? AND a.course=? AND a.source=? AND a.paper=? AND a.mode=? AND a.submitted>0
    ORDER BY (a.pending>0),a.score DESC,a.submitted,a.uid`).bind(room,course(code),source,paper,mode));
  const rows=[],pending=[],seen=new Set();
  for(const {uid,number,...entry} of candidates) {
    if(seen.has(uid))continue;
    seen.add(uid);entry.studentTail=number?number.slice(Math.max(1,number.length-4)):'';entry.own=uid===owner;
    if(entry.pending)pending.push(entry);
    else {entry.rank=rows.at(-1)?.score===entry.score?rows.at(-1).rank:rows.length+1;rows.push(entry);}
  }
  return {rows,pending};
}
async function teacherLogin(req,env,room,legacy,input) {
  const password=string(input.password,128);
  if(typeof legacy.verifyTeacher!=='function')fail('原管理台身份校验暂时不可用。',503);
  const headers=new Headers(req.headers);headers.set('Authorization','Bearer '+password);
  const rejected=await legacy.verifyTeacher(new Request(req.url,{headers}),env.DB);
  if(rejected)fail(rejected.status===429?'尝试次数过多，请稍后再试。':'管理口令错误。',rejected.status);
  const key=token(),remember=input.remember===true;
  await env.DB.prepare('INSERT INTO dual_teachers VALUES(?,?,?)').bind(await digest(key),room,Date.now()+(remember?30:1)*day).run();
  return json({ok:true},{'Set-Cookie':teacherCookie(key,remember)});
}
async function visit(env,room,who,data) {
  const code=course(data.course),visitor=await digest(string(data.visitor,160));
  const key=room+':'+code+':'+visitor,now=Date.now(),uid=who?.uid||null;
  if(presence.size>2500)for(const [k,x] of presence){if(now-x.last>300000)presence.delete(k);}
  presence.set(key,{last:now,uid});
  if(data.view!==false) {
    await env.DB.prepare(`INSERT INTO dual_visits VALUES(?,?,?,?,?,1,?) ON CONFLICT(room,course,visitor)
      DO UPDATE SET last=excluded.last,uid=excluded.uid,hits=hits+1`).bind(room,code,visitor,now,now,uid).run();
  }
  return {ok:true};
}
async function overview(env,room,code) {
  const db=env.DB;
  const [students,attempts,notices,settings,traffic,recent,persistedPresence]=await Promise.all([
    all(db.prepare(`SELECT ${numberSQL} AS student,r.real_name AS realName,${displaySQL} AS name,r.active AS enabled FROM roster r
      LEFT JOIN dual_nicknames n ON n.room=r.room AND n.uid=r.student WHERE r.room=? AND r.removed=0 AND ${numberSQL} IS NOT NULL ORDER BY ${numberSQL}`).bind(room)),
    all(db.prepare(`SELECT a.*,${numberSQL} AS student,r.real_name AS realName,${displaySQL} AS name FROM dual_scores a
      JOIN roster r ON r.room=a.room AND r.student=a.uid AND r.removed=0
      LEFT JOIN dual_nicknames n ON n.room=a.room AND n.uid=a.uid WHERE a.room=? AND a.course=? ORDER BY a.updated DESC`).bind(room,code)),
    all(db.prepare("SELECT id,course,title,body,published,updated FROM dual_notices WHERE room=? AND course IN (?,'all') ORDER BY updated DESC,id DESC").bind(room,code)),
    config(db,room,code),
    db.prepare('SELECT COUNT(*) AS visitors,COALESCE(SUM(hits),0) AS views FROM dual_visits WHERE room=? AND course=?').bind(room,code).first(),
    all(db.prepare(`SELECT v.visitor,v.uid,v.first,v.last,v.hits,${numberSQL} AS student,r.real_name AS realName,
      CASE WHEN ${numberSQL} IS NULL THEN NULL ELSE ${displaySQL} END AS name
      FROM dual_visits v LEFT JOIN roster r ON r.room=v.room AND r.student=v.uid AND r.removed=0
      LEFT JOIN dual_nicknames n ON n.room=v.room AND n.uid=v.uid WHERE v.room=? AND v.course=? ORDER BY v.last DESC LIMIT 100`).bind(room,code)),
    all(db.prepare('SELECT visitor,uid,last FROM dual_visits WHERE room=? AND course=? AND last>=?').bind(room,code,Date.now()-300000))
  ]);
  const prefix=room+':'+code+':',cutoff=Date.now()-300000;
  const online=new Map(persistedPresence.map(v=>[prefix+v.visitor,v]));
  for(const [k,v] of presence)if(k.startsWith(prefix)&&v.last>=cutoff)online.set(k,v);
  traffic.studentsOnline=new Set([...online.values()].map(x=>x.uid).filter(Boolean)).size;
  traffic.guestsOnline=[...online.values()].filter(x=>!x.uid).length;
  traffic.online=traffic.studentsOnline+traffic.guestsOnline;
  traffic.recent=recent.map(({visitor,uid,...row})=>({...row,online:online.has(prefix+visitor)}));
  return {students,attempts:attempts.map(({room,uid,...r})=>({...r,detail:JSON.parse(r.detail)})),notices,config:settings,traffic};
}
async function updateStudents(db,room,input) {
  const action=input.action;
  if(action==='upsert'){
    const entries=input.students;
    if(!Array.isArray(entries)||!entries.length||entries.length>500)fail('每次最多可导入500名学生。');
    const admin=await roomCredential(db,room);
    if(!admin)fail('请先在原班级管理台完成名单初始化。',409);
    const items=await Promise.all(entries.map(async item=>{
      const num=number(item.student),real=string(item.realName||'',60,true);
      return {uid:await digest('student-v1:'+admin.token+':'+num),number:num,real};
    }));
    // A rename preserves student (the stable key) and changes lookup. Match on the lookup digest.
    const packed=JSON.stringify([...new Map(items.map(item=>[item.uid,item])).values()]);
    await db.batch([
      db.prepare(`WITH vals AS (SELECT json_extract(value,'$.uid') uid,json_extract(value,'$.number') num,json_extract(value,'$.real') real FROM json_each(?))
        UPDATE roster SET number=vals.num,real_name=vals.real,removed=0,active=CASE WHEN roster.removed=1 THEN 1 ELSE active END
        FROM vals WHERE room=? AND COALESCE(lookup,student)=vals.uid`).bind(packed,room),
      db.prepare(`WITH vals AS (SELECT json_extract(value,'$.uid') uid,json_extract(value,'$.number') num,json_extract(value,'$.real') real FROM json_each(?))
        INSERT INTO roster(room,student,number,lookup,real_name,active,removed) SELECT ?,lower(hex(randomblob(32))),num,uid,real,1,0 FROM vals
        WHERE NOT EXISTS(SELECT 1 FROM roster WHERE room=? AND COALESCE(lookup,student)=vals.uid)`).bind(packed,room,room)
    ]);
  }else if(action==='profile'){
    const result=await db.prepare(`UPDATE roster SET real_name=?,display_name=? WHERE room=? AND student=(
      SELECT r.student FROM roster r LEFT JOIN dual_nicknames n ON n.room=r.room AND n.uid=r.student
      WHERE r.room=? AND ${numberSQL}=? AND r.removed=0)`)
      .bind(string(input.realName||'',60,true),string(input.name,40),room,room,number(input.student)).run();
    if(!result.meta.changes)fail('找不到该学号。',404);
  }else if(['enable','disable','delete'].includes(action)){
    if(!Array.isArray(input.students)||!input.students.length||input.students.length>500)fail('请选择1至500个学号。');
    const nums=JSON.stringify(input.students.map(number));
    const found=await all(db.prepare(`SELECT r.student AS uid FROM roster r LEFT JOIN dual_nicknames n ON n.room=r.room AND n.uid=r.student
      WHERE r.room=? AND ${numberSQL} IN (SELECT value FROM json_each(?)) AND r.removed=0`).bind(room,nums));
    const uids=JSON.stringify(found.map(row=>row.uid));
    const group="uid IN (SELECT value FROM json_each(?))";
    const operations=[];
    if(action!=='enable')operations.push(db.prepare("DELETE FROM dual_sessions WHERE room=? AND "+group).bind(room,uids));
    if(action==='delete'){
      for(const table of ['dual_scores','dual_nicknames']){
        operations.push(db.prepare("DELETE FROM "+table+" WHERE room=? AND "+group).bind(room,uids));
      }
    }
    const changes={enable:'active=1',disable:'active=0',delete:'active=0,removed=1,real_name=NULL,display_name=NULL'}[action];
    operations.push(db.prepare('UPDATE roster SET '+changes+' WHERE room=? AND student IN (SELECT value FROM json_each(?)) AND removed=0').bind(room,uids));
    await db.batch(operations);
  }else fail('不支持的名单操作。');
  return {ok:true};
}
async function notice(db,room,data) {
  const scope=data.course==='all'?'all':course(data.course),title=string(data.title,120),body=string(data.body,8000);
  const values=[scope,title,body,data.published?1:0,Date.now()];
  if(data.id) {
    const r=await db.prepare('UPDATE dual_notices SET course=?,title=?,body=?,published=?,updated=? WHERE room=? AND id=?').bind(...values,room,amount(data.id,Number.MAX_SAFE_INTEGER)).run();
    if(!r.meta.changes)fail('公告不存在。',404);
  }else await db.prepare('INSERT INTO dual_notices(room,course,title,body,published,updated) VALUES(?,?,?,?,?,?)').bind(room,...values).run();
  return {ok:true};
}
export async function routeClass(req,env,url,legacy={}) {
  const path=url.pathname;
  const common=['info','config','login','me','logout','rank','visit','sync'];
  if(!path.startsWith('/api/teacher/') && !(path.startsWith('/api/class/')&&common.includes(path.slice(11))))return null;
  const db=env.DB,room=env.DUAL_ROOM||legacy.room;
  if(!room)fail('班级服务尚未配置。',503);
  const query=url.searchParams,code=course(query.get('course')||'oop'),post=req.method==='POST';
  if(!['GET','POST'].includes(req.method))fail('请求方式不支持。',405);
  let data={};
  if(post){
    if(!req.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))fail('需要 JSON 请求。',415);
    const raw=await req.text();
    if(raw.length>500000)fail('请求内容过大。',413);
    try {data=JSON.parse(raw);}catch{fail('JSON 格式无效。');}
    if(!data || typeof data!=='object'||Array.isArray(data))fail('请求格式无效。');
  }
  const key=req.method+' '+path;
  switch(key){
    case 'GET /api/class/info':return json({app:'two-course-class',online:true});
    case 'GET /api/class/config':return json(await config(db,room,code));
    case 'POST /api/class/login':return studentLogin(db,room,data);
    case 'GET /api/class/me':{
      const who=await requestIdentity(req,env,legacy);return json({student:who.student,name:who.name});
    }
    case 'POST /api/class/logout':{
      if(bearer(req))await db.prepare('UPDATE dual_sessions SET managed_ok=0 WHERE digest=? AND managed_ok=1').bind(await digest(bearer(req))).run();
      return json({ok:true},{'Set-Cookie':'__Secure-dual_student=; Path='+cookiePath+'; Max-Age=0; HttpOnly; Secure; SameSite=Strict'});
    }
    case 'POST /api/class/visit':return json(await visit(env,room,bearer(req)?await requestIdentity(req,env,legacy):null,data));
    case 'POST /api/class/sync':return json(await saveSummary(env,await requestIdentity(req,env,legacy),data,'practice'));
    case 'GET /api/class/rank':{
      const who=await requestIdentity(req,env,legacy);
      return json(await ranking(db,who.room,code,string(query.get('paper'),4000),string(query.get('mode'),40),who.uid));
    }
    case 'POST /api/teacher/login':return teacherLogin(req,env,room,legacy,data);
  }
  if(!path.startsWith('/api/teacher/'))fail('入口不存在。',404);
  const teacher=await requireTeacher(req,env);
  if(teacher.room!==room)fail('班级不匹配。',403);
  switch(key){
    case 'GET /api/teacher/state':return json(await overview(env,room,code));
    case 'GET /api/teacher/rank':return json(await ranking(db,room,code,string(query.get('paper'),4000),string(query.get('mode'),40)));
    case 'POST /api/teacher/students':return json(await updateStudents(db,room,data));
    case 'POST /api/teacher/notice':return json(await notice(db,room,data));
    case 'POST /api/teacher/config':{
      await db.prepare(`INSERT INTO dual_config VALUES(?,?,?,?,?) ON CONFLICT(room,course) DO UPDATE SET
        loginTitle=excluded.loginTitle,loginText=excluded.loginText,loginButton=excluded.loginButton`)
        .bind(room,course(data.course),string(data.loginTitle,80),string(data.loginText||'',500,true),string(data.loginButton,30)).run();
      return json({ok:true});
    }
    case 'POST /api/teacher/workbench':return json({url:legacy.base?legacy.base.replace(/\/$/,'')+'/admin':cookiePath+'admin'});
    case 'POST /api/teacher/logout':{
      await db.prepare('DELETE FROM dual_teachers WHERE digest=?').bind(await digest(cookie(req,cookieName))).run();
      return json({ok:true},{'Set-Cookie':teacherCookie('',true)});
    }
    default:fail('入口不存在。',404);
  }
}
