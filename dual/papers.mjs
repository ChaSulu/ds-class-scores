const sections = ['单选题', '填空题', '判断题', '简答题', '编程题'];
const mimeTypes = new Set(('image/png image/jpeg image/gif image/webp image/avif image/bmp audio/mpeg audio/mp3 audio/mp4 audio/x-m4a audio/wav audio/x-wav audio/webm audio/ogg audio/flac audio/aac audio/x-flac video/webm video/mp4 application/ogg').split(' '));
const dump = JSON.stringify;
const parse = JSON.parse;
const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
const id = () => crypto.randomUUID().replaceAll('-', '');
const original = 'practice';
const joined = 'SELECT a.*,e.title,e.minutes,e.opens,e.closes,e.paused,e.snapshot FROM dual_paper_attempts a JOIN dual_exams e ON e.id=a.exam';
function fail(message, status=400) { throw Object.assign(new Error(message), {status}); }
function stmt(env, sql, ...values) { return env.DB.prepare(sql).bind(...values); }
async function all(env, sql, ...values) { return (await stmt(env, sql, ...values).all()).results; }
async function one(env, sql, ...values) { return await stmt(env, sql, ...values).first() || fail('找不到这条记录。',404); }
async function change(env, sql, ...values) {
    const result = await stmt(env, sql, ...values).run();
    if (!result.meta.changes) fail('记录已变更，请刷新后重试。',409);
}
function text(value, name, limit=50000) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) fail('请检查'+name+'。');
    return value.trim();
}
function number(value, low, high, name, integer=false) {
    if (!Number.isFinite(value) || value<low || value>high || (integer && !Number.isSafeInteger(value))) fail('请检查'+name+'。');
    return value;
}
function object(value) { return value && typeof value==='object' && !Array.isArray(value); }
function bytesResponse(body,mime,headers={},status=200) {
    return new Response(body,{status, headers:{'Content-Type':mime,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff', ...headers}});
}
const json = data => bytesResponse(dump(data),'application/json; charset=utf-8');
const redirect = (url,headers={}) => bytesResponse(null,'text/plain',{'Location':url,...headers},303);
const webBase = ctx => (ctx.web || 'https://chasulu.github.io/ds-practice-room/dual').replace(/\/$/,'');
const apiBase = ctx => ctx.base.replace(/\/$/,'');
async function readBytes(request,max) {
    if (Number(request.headers.get('Content-Length'))>max) fail('提交的文件过大。',413);
    const reader=request.body?.getReader();
    if (!reader) fail('缺少请求内容。');
    const chunks=[]; let length=0;
    while (true) {
        const {value,done}=await reader.read();
        if (done) break;
        length+=value.length;
        if (length>max) { await reader.cancel(); fail('提交的文件过大。',413); }
        chunks.push(value);
    }
    const result=new Uint8Array(length); let at=0;
    for (const chunk of chunks) { result.set(chunk,at); at+=chunk.length; }
    return result;
}
async function body(request,max=1024*1024) {
    let value;
    const bytes=await readBytes(request,max);
    try { value=parse(new TextDecoder().decode(bytes)); } catch { fail('JSON 文件格式有误。'); }
    return object(value) ? value : fail('提交内容应为对象。');
}
function question(b) {
    const section=number(b.section,0,4,'题型',true);
    const q={section, prompt:text(b.prompt,'题干'), points:number(b.points,0.1,1000,'分值'), explanation:String(b.explanation||'').trim().slice(0,50000)};
    if (section===0 || section===2) {
        const opts=section===2 ? ['对','错'] : b.options;
        if (!Array.isArray(opts) || opts.length<2 || opts.length>12) fail('单选题需要 2 至 12 个选项。');
        q.options=opts.map(x=>text(x,'选项',5000)); q.answer=number(b.answer,0,opts.length-1,'正确选项',true);
    } else if (section===1) {
        if (!Array.isArray(b.answer) || !b.answer.length || b.answer.length>50) fail('请填写各空参考答案。');
        q.answer=b.answer.map(v=>{
            if (!Array.isArray(v) || !v.length) fail('每个空都需要参考答案。');
            return v.map(s=>text(s,'填空答案',5000));
        });
    } else q.answer=text(b.answer,'参考答案');
    return q;
}
function blank(bank) {
    return {answers:bank.map(q=>q.section===1 ? q.answer.map(()=>'') : q.section<3 ? null : ''),
        flagged:bank.map(()=>false), richAnswers:{}, mediaRefs:{}};
}
function checkedWork(bank,work,media) {
    if (!Array.isArray(work?.answers) || work.answers.length!==bank.length) fail('答题数量与试卷不符。');
    const clean=blank(bank);
    bank.forEach((q,i)=>{
        const a=work.answers[i];
        if (q.section===0 || q.section===2) {
            if (a!==null) number(a,0,q.options.length-1,'选择答案',true);
        } else if (q.section===1) {
            if (!Array.isArray(a)||a.length!==q.answer.length||a.some(s=>typeof s!=='string')) fail('填空数量与试题不符。');
        } else {
            if (typeof a!=='string') fail('请检查主观题答案。');
            const fmt=work.richAnswers?.[i];
            if (fmt?.text===a && typeof fmt.html==='string') clean.richAnswers[i]={text:a,html:fmt.html};
            const refs=work.mediaRefs?.[i]||[];
            if (!Array.isArray(refs)) fail('附件列表无效。');
            if (refs.length) clean.mediaRefs[i]=refs.map(ref=>{
                if (!media.has(ref?.key)||!['image','audio'].includes(ref.kind)) fail('附件尚未保存，请重新加载附件。');
                return {key:ref.key,kind:ref.kind,name:text(ref.name,'附件名',300)};
            });
        }
        clean.answers[i]=a; clean.flagged[i]=!!work.flagged?.[i];
    });
    if (new TextEncoder().encode(dump(clean)).length>1500000) fail('本份答卷的文字内容超过保存上限。',413);
    return clean;
}
function grades(row,bank) {
    const work=parse(row.work), marks=parse(row.marks||'{}');
    const norm=s=>s.normalize('NFKC').trim();
    let auto=0,manual=0,pending=0,maximum=0;
    const values=bank.map((q,i)=>{
        const a=work.answers[i]; let score;
        if (q.section===1) score=q.points*a.filter((v,j)=>q.answer[j].some(s=>norm(s)===norm(v))).length/a.length;
        else if (q.section<3) score=a===q.answer ? q.points : 0;
        else score=marks[i] ?? (a.trim() || work.mediaRefs[i]?.length ? null : 0);
        maximum+=q.points;
        if (q.section<3) auto+=score;
        else if (score===null) pending++;
        else manual+=score;
        return score;
    });
    return {values,auto:round(auto),manual:round(manual),pending,maximum:round(maximum),total:pending?null:round(auto+manual)};
}
function summary(row) {
    const bank=parse(row.snapshot), work=parse(row.work), score=grades(row,bank), detail=new Map();
    bank.forEach((q,i)=>{
        let stat=detail.get(q.section);
        if (!stat) {stat={label:sections[q.section],answered:0,total:0,correct:0,partial:0,wrong:0};detail.set(q.section,stat);}
        const a=work.answers[i];
        const filled=!!(Array.isArray(a)?a.some(v=>v.trim()):typeof a==='string'?a.trim():a!==null)||!!work.mediaRefs[i]?.length;
        stat.total++; if (filled) stat.answered++;
        if (row.submitted && filled && score.values[i]!==null) stat[score.values[i]===q.points?'correct':score.values[i]>0?'partial':'wrong']++;
    });
    return {course:'oop',id:'published:'+row.id,mode:'exam',paper:'published:'+row.exam,label:row.title,started:row.started,
        revision:2*(1+row.revision+row.grade_version)+Number(!!row.submitted),answered:[...detail.values()].reduce((n,g)=>n+g.answered,0),
        total:bank.length,submitted:row.submitted,score:row.submitted?round(score.auto+score.manual):0,maxScore:score.maximum,
        pending:row.submitted?score.pending:0,detail:[...detail.values()]};
}
function who(row) {return {uid:row.uid,room:row.room,student:row.student,name:row.name};}
function sync(row,ctx) { if (row.uid && row.started) return ctx.syncManaged(who(row),summary(row)); }
function admission(exam) {
    if (!exam.snapshot) fail('试卷尚未发布。',404);
    if (exam.paused) fail('教师已暂停入场。',409);
    const now=Date.now();
    if (exam.opens && now<exam.opens) fail('考试尚未开始。',409);
    if (exam.closes && now>=exam.closes) fail('考试已经截止。',409);
}
const examById=(env,key)=>one(env,'SELECT * FROM dual_exams WHERE id=?',key);
async function paperRow(env,key) {
    const row=await one(env,joined+' WHERE a.id=?',key);
    if (!row.submitted && row.deadline && row.deadline<=Date.now()) {
        await stmt(env,'UPDATE dual_paper_attempts SET submitted=deadline WHERE id=? AND submitted IS NULL',key).run();
        return one(env,joined+' WHERE a.id=?',key);
    }
    return row;
}
export async function publishedList(env) {
    const rows=await all(env,"SELECT id,title,minutes,json_array_length(question_ids) AS total FROM dual_exams WHERE id!='practice' AND snapshot IS NOT NULL AND paused=0 AND (opens IS NULL OR opens<=?) AND (closes IS NULL OR closes>?) ORDER BY created DESC",Date.now(),Date.now());
    return {papers:rows.map(r=>({...r,url:'/exam/'+r.id}))};
}
async function digest(input) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input))),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function enterPaper(env,examId,identity) {
    if (!identity?.uid || !identity?.room || !identity?.session) fail('请先登录班级账号。',401);
    const exam=await examById(env,examId);
    const req=dump([identity.room,identity.uid,exam.id]);
    let attempt=await stmt(env,'SELECT id FROM dual_paper_attempts WHERE request_id=?',req).first();
    if (!attempt) {
        admission(exam);
        if (exam.id===original || exam.id.startsWith('set-')) fail('请从自由练习进入原卷。');
        await stmt(env,'INSERT OR IGNORE INTO dual_paper_attempts(id,exam,request_id,uid,room,name,student,created,work) VALUES(?,?,?,?,?,?,?,?,?)',
            id(),exam.id,req,identity.uid,identity.room,identity.name,identity.student,Date.now(),dump(blank(parse(exam.snapshot)))).run();
        attempt=await one(env,'SELECT id FROM dual_paper_attempts WHERE request_id=?',req);
    }
    const token=id()+id();
    const ticketIdentity={uid:identity.uid,room:identity.room,name:identity.name,student:identity.student,session:identity.session};
    const now=Date.now();
    if (await stmt(env,'SELECT 1 FROM dual_paper_tickets WHERE expires<=? LIMIT 1',now).first()) {
        await stmt(env,'DELETE FROM dual_paper_tickets WHERE expires<=?',now).run();
    }
    await stmt(env,'INSERT INTO dual_paper_tickets(digest,attempt,identity,expires) VALUES(?,?,?,?)',await digest(token),attempt.id,dump(ticketIdentity),now+60000).run();
    return {url:'/class-enter/'+token};
}
async function settleExpired(env,room,examId) {
    const now=Date.now(), scope='room=?'+(examId?' AND exam=?':''), args=[room,...(examId?[examId]:[])];
    const due=scope+' AND submitted IS NULL AND deadline<=?';
    if (await stmt(env,'SELECT 1 AS due FROM dual_paper_attempts WHERE '+due+' LIMIT 1',...args,now).first()) {
        await stmt(env,'UPDATE dual_paper_attempts SET submitted=deadline WHERE '+due,...args,now).run();
    }
}
export async function publishedAttempts(env,room,examId) {
    await settleExpired(env,room,examId);
    const args=examId?[room,examId]:[room];
    // Full papers are fetched only when the authoritative score table missed a change or a deadline.
    const rows=await all(env,joined+" LEFT JOIN dual_scores s ON s.room=a.room AND s.course='oop' AND s.uid=a.uid AND s.source='managed' AND s.id='published:'||a.id WHERE a.room=? AND a.started IS NOT NULL AND a.uid!='' AND (s.id IS NULL OR s.revision<(2*(1+a.revision+a.grade_version)+(a.submitted IS NOT NULL)))"+(examId?' AND a.exam=? AND a.submitted IS NOT NULL':''),...args);
    return rows.map(row=>({who:who(row),payload:summary(row)}));
}

function mediaStatements(env,aid,key,mime,bytes) {
    if (!mimeTypes.has(mime) || !bytes.length || bytes.length>32*1048576) fail('附件须为 32 MB 内的图片或音频。');
    const sql=[stmt(env,'INSERT INTO dual_paper_media(attempt,key,mime,size) VALUES(?,?,?,?)',aid,key,mime,bytes.length)];
    const step=1024*1024;
    for(let pos=0;pos<bytes.length;pos+=step) sql.push(stmt(env,'INSERT INTO dual_paper_chunks(attempt,key,part,content) VALUES(?,?,?,?)',aid,key,pos/step,bytes.slice(pos,pos+step).buffer));
    return sql;
}
async function mediaFile(env,aid,key) {
    const meta=await one(env,'SELECT mime,size FROM dual_paper_media WHERE attempt=? AND key=?',aid,key);
    const parts=await all(env,'SELECT content FROM dual_paper_chunks WHERE attempt=? AND key=? ORDER BY part',aid,key);
    const content=new Blob(parts.map(row=>new Uint8Array(row.content)),{type:meta.mime});
    return bytesResponse(content,meta.mime,{'Content-Security-Policy':"default-src 'none'; sandbox"});
}
function viewRecord(row) {
    const {id,exam,title,name,student,created,started,deadline,submitted,comment,grade_version}=row;
    return {id,exam,title,name,student,created,started,deadline,submitted,comment,grade_version,offline:!row.uid,score:submitted?grades(row,parse(row.snapshot)):null};
}
function viewExam(e) {
    const {id,title,minutes,opens,closes,created,version}=e;
    const data={id,title,minutes,opens,closes,created,version,ids:parse(e.question_ids),published:!!e.snapshot,paused:!!e.paused};
    if (e.snapshot) data.maximum=round(parse(e.snapshot).reduce((n,q)=>n+q.points,0));
    return data;
}
function csv(records) {
    function cell(v) {
        let s=String(v??'');
        if (typeof v==='string' && /^[=+@-]/.test(s.trimStart())) s="'"+s;
        return '"'+s.replaceAll('"','""')+'"';
    }
    const rows=[['试卷','姓名','学号','开始时间','交卷时间','客观题','主观题已评','待批题数','总分','满分','评语']];
    const stamp=t=>t ? new Date(t+8*3600000).toISOString().slice(0,19).replace('T',' ') : '';
    for(const r of records.filter(v=>v.score)) {
        const s=r.score;
        rows.push([r.title,r.name,r.student,stamp(r.started),stamp(r.submitted),s.auto,s.manual,s.pending,s.total,s.maximum,r.comment]);
    }
    return bytesResponse('\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n','text/csv; charset=utf-8',{'Content-Disposition':'attachment; filename="practice-scores.csv"'});
}
async function importWork(env,b) {
    const subset=b.format==='oop-question-set-v1';
    if (!subset && (b.format!=='communication-practice-answer-v1'||b.paper!=='oop-python-practice-20261126-v1')) fail('请选择程序设计练习导出的答卷 JSON。');
    if (typeof b.id!=='string'||!/^[a-f0-9-]{16,80}$/.test(b.id)) fail('答卷编号无效。');
    const req='offline:'+b.id;
    const find=()=>stmt(env,'SELECT id FROM dual_paper_attempts WHERE request_id=?',req).first();
    const previous=await find();
    if (previous) return {...previous,existing:true};
    const start=number(b.openedAt,1,253402300799000,'开始时间',true), end=number(b.submitted,start,253402300799000,'交卷时间',true);
    const name=text(b.name,'姓名',60), student=text(b.student,'学号',60);
    const exam=await examById(env,original), aid=id(), sql=[], media=new Map(), blobs=[];
    let bank=parse(exam.snapshot), eid=original;
    if (subset) {
        const ref=text(b.paper,'题集编号',4000);
        if (!/^[1-9]\d*(\.[1-9]\d*)*$/.test(ref)) fail('题集编号无效。');
        const ids=ref.split('.').map(Number), originalIds=parse(exam.question_ids);
        if (new Set(ids).size!==ids.length || ids.some(n=>!Number.isSafeInteger(n))) fail('题集编号有误或包含重复题号。');
        const catalog=new Map(bank.map((q,i)=>[i+1,{id:originalIds[i],question:q}]));
        const extra=ids.filter(n=>n>bank.length);
        if (extra.length) {
            const rows=await all(env,'SELECT source_number,id,source_body FROM dual_questions WHERE source_number IN (SELECT value FROM json_each(?))',dump(extra));
            for (const row of rows) catalog.set(row.source_number,{id:row.id,question:parse(row.source_body)});
        }
        if (ids.some(n=>!catalog.has(n))) fail('题库中找不到该题号。');
        eid='set-'+ref; bank=ids.map(n=>catalog.get(n).question);
        sql.push(stmt(env,'INSERT OR IGNORE INTO dual_exams(id,title,minutes,question_ids,snapshot,created,paused) VALUES(?,?,?,?,?,?,1)',eid,text(b.title||'自选练习','名称',180),120,dump(ids.map(n=>catalog.get(n).id)),dump(bank),Date.now()));
    }
    if (!object(b.work)) fail('缺少答题记录。');
    let size=0;
    for(const refs of Object.values(b.work.mediaRefs||{})) {
        if (!Array.isArray(refs)) fail('附件列表无效。');
        for(const ref of refs) {
            const old=ref?.key, f=b.files?.[old];
            if (!object(f)||typeof f.data!=='string'||typeof f.mime!=='string') fail('附件缺失。');
            if (!media.has(old)) {
                const key=id(),mime=f.mime.split(';')[0].toLowerCase();
                let content;
                try {content=Uint8Array.from(atob(f.data),c=>c.charCodeAt(0));} catch {fail('附件编码无效。');}
                size+=content.length;
                if (size>32*1048576) fail('一次导入的附件总量最多 32 MB。',413);
                blobs.push(...mediaStatements(env,aid,key,mime,content)); media.set(old,key);
            }
            ref.key=media.get(old);
        }
    }
    const work=checkedWork(bank,b.work,new Set(media.values()));
    sql.push(stmt(env,'INSERT INTO dual_paper_attempts(id,exam,request_id,name,student,created,started,submitted,work) VALUES(?,?,?,?,?,?,?,?,?)',
        aid,eid,req,name,student,Date.now(),start,end,dump(work)),...blobs);
    try { await env.DB.batch(sql); }
    catch (err) {const winner=await find();if(winner)return {...winner,existing:true};throw err;}
    return {id:aid,existing:false};
}
async function questions(env,path,b) {
    const [key,action]=path;
    if (key && action==='archive' && path.length===2) {
        await change(env,'UPDATE dual_questions SET archived=1,version=version+1 WHERE id=? AND version=?',key,b.version??0);
        return {ok:true};
    }
    if (path.length>1) fail('入口不存在。',404);
    const q=question(b);
    if (!key) {
        const result=await stmt(env,'INSERT INTO dual_questions(body) VALUES(?)',dump(q)).run();
        return {id:result.meta.last_row_id};
    }
    if (q.section===4) {
        const row=await one(env,'SELECT source_body FROM dual_questions WHERE id=?',key);
        const source=row.source_body && parse(row.source_body);
        if (source?.judgeKey && source.prompt===q.prompt) q.judgeKey=source.judgeKey;
    }
    await change(env,'UPDATE dual_questions SET body=?,version=version+1 WHERE id=? AND version=? AND archived=0',dump(q),key,b.version??0);
    return {id:Number(key)};
}
async function exams(env,path,b) {
    const [key,action]=path;
    if (action==='snapshot' && !b) return {bank:parse((await examById(env,key)).snapshot||'[]')};
    if (!b || path.length>2) fail('入口不存在。',404);
    if (key===original || key?.startsWith('set-')) fail('原卷和导入题集已固定。',409);
    const ver=b.version??0;
    if (action==='discard') {
        await change(env,'DELETE FROM dual_exams WHERE id=? AND version=? AND snapshot IS NULL',key,ver); return {ok:true};
    }
    if (action==='admission' && typeof b.paused==='boolean') {
        await change(env,'UPDATE dual_exams SET paused=?,version=version+1 WHERE id=? AND version=? AND snapshot IS NOT NULL',Number(b.paused),key,ver);return {ok:true};
    }
    if (action==='publish') {
        const exam=await examById(env,key);
        if (exam.snapshot) return {ok:true};
        const list=parse(exam.question_ids);
        if (!list.length || (exam.closes && exam.closes<=Date.now())) fail('发布需要至少一道题，截止时间须晚于当前时间。');
        // Take the ordered snapshot in the same SQLite statement as the version and archive checks.
        const sorted=' FROM json_each(dual_exams.question_ids) j JOIN dual_questions q ON q.id=j.value WHERE q.archived=0 ORDER BY json_extract(q.body,\'$.section\'),j.key';
        await change(env,'UPDATE dual_exams SET snapshot=(SELECT json_group_array(json(body)) FROM (SELECT q.body'+sorted+')),question_ids=(SELECT json_group_array(id) FROM (SELECT q.id'+sorted+')),version=version+1 WHERE id=? AND version=? AND snapshot IS NULL AND json_array_length(question_ids)=(SELECT count(*) FROM json_each(dual_exams.question_ids) j JOIN dual_questions q ON q.id=j.value WHERE q.archived=0)',key,ver);
        return {ok:true};
    }
    if (action) fail('入口不存在。',404);
    const title=text(b.title,'试卷名称',120),minutes=number(b.minutes,1,1440,'时长',true);
    const date=n=>n==null?null:number(n,1,253402300799000,'日期',true);
    const opens=date(b.opens),closes=date(b.closes),ids=b.ids;
    if (opens && closes && opens>=closes) fail('结束时间须晚于开始时间。');
    if (!Array.isArray(ids)||ids.length>1000||ids.some(n=>!Number.isSafeInteger(n))||new Set(ids).size!==ids.length) fail('试题列表有误。');
    const valid=await one(env,'SELECT count(*) AS n FROM dual_questions q JOIN json_each(?) j ON j.value=q.id WHERE q.archived=0',dump(ids));
    if (valid.n!==ids.length) fail('试卷包含已归档的题目。');
    if (key) {
        await change(env,'UPDATE dual_exams SET title=?,minutes=?,opens=?,closes=?,question_ids=?,version=version+1 WHERE id=? AND version=? AND snapshot IS NULL',title,minutes,opens,closes,dump(ids),key,ver);
        return {id:key};
    }
    const eid=id().slice(0,16);
    await stmt(env,'INSERT INTO dual_exams(id,title,minutes,opens,closes,question_ids,created) VALUES(?,?,?,?,?,?,?)',eid,title,minutes,opens,closes,dump(ids),Date.now()).run();
    return {id:eid};
}
async function administer(request,env,path,ctx) {
    const teacher=await ctx.requireTeacher();
    const [group,key,action,mediaKey]=path, post=request.method==='POST';
    if (group==='import' && post) return json(await importWork(env,await body(request,48*1048576)));
    if ((group==='state'||group==='export') && !post) {
        await settleExpired(env,teacher.room);
        const rows=(await all(env,joined+' ORDER BY a.created DESC')).map(viewRecord);
        if (group==='export') return csv(rows);
        const qs=await all(env,'SELECT * FROM dual_questions ORDER BY id');
        const es=await all(env,'SELECT * FROM dual_exams ORDER BY created DESC');
        return json({attempts:rows,questions:qs.map(q=>({...parse(q.body),id:q.id,version:q.version,archived:!!q.archived})),exams:es.map(viewExam)});
    }
    if (group==='questions'&&post) return json(await questions(env,path.slice(1),await body(request)));
    if (group==='exams') return json(await exams(env,path.slice(1),post?await body(request):null));
    if (group==='attempts' && key) {
        const row=await paperRow(env,key), bank=parse(row.snapshot);
        if (!action && !post) return json({...viewRecord(row),bank,work:parse(row.work)});
        if (action==='media' && !post) return mediaFile(env,key,mediaKey);
        if (action==='grade' && post) {
            const b=await body(request),marks={};
            if (!object(b.marks)||typeof (b.comment??'')!=='string'||(b.comment||'').length>5000) fail('请检查评分和评语。');
            bank.forEach((q,i)=>{if(q.section>=3 && b.marks[i]!=null) marks[i]=number(b.marks[i],0,q.points,'主观题得分');});
            await change(env,'UPDATE dual_paper_attempts SET marks=?,comment=?,grade_version=grade_version+1 WHERE id=? AND submitted IS NOT NULL AND grade_version=?',dump(marks),(b.comment||'').trim(),key,b.version??-1);
            await sync(await paperRow(env,key),ctx);
            return json({ok:true});
        }
    }
    fail('入口不存在。',404);
}

async function assetText(ctx,path) {
    const response=await ctx.assets(path);
    if (!response.ok) fail('考试页面资源暂时不可用。',503);
    return response.text();
}
async function paperPage(row,ctx) {
    const [template,adapter]=await Promise.all([assetText(ctx,'/原程序设计练习.html'),assetText(ctx,'/managed.js')]);
    const bank=parse(row.snapshot);
    const visible=row.submitted?bank:bank.map(({answer,explanation,...q})=>q.section===1?{...q,answer:answer.map(()=>[])}:q);
    const info={id:row.id,exam:row.exam,name:row.name,student:row.student,title:row.title,minutes:row.minutes,opens:row.opens,closes:row.closes,
        openedAt:row.started,deadline:row.deadline,submitted:row.submitted,revision:row.revision,work:parse(row.work),score:row.submitted?grades(row,bank):null,
        comment:row.comment,gradeVersion:row.grade_version};
    const inline=v=>dump(v).replaceAll('<','\\u003c').replaceAll('&','\\u0026');
    const bankPattern=/(<script>const BANK = )\[[\s\S]*?^\]/m;
    if (!bankPattern.test(template)||!template.includes('/* session-data */ null')||!template.includes('/* managed-client */')) fail('试卷模板版本不匹配。',503);
    const cover='<style>html[data-class-cover] body,html[data-class-cover] body *,html[data-class-cover] dialog::backdrop{visibility:hidden!important}html[data-class-cover]::before{content:attr(data-class-cover);position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#f4f7fa;color:#465d71;font:15px system-ui}</style>';
    const page=template.replace(/<script\b(?=[^>]*\bid\s*=\s*["']oop-supplement["'])[^>]*>[\s\S]*?<\/script\s*>/gi,'')
        .replace('<html lang="zh-CN">','<html lang="zh-CN" data-class-cover="正在核对当前班级身份…">')
        .replace('<head>',()=>'<head>'+cover+'<script src="'+webBase(ctx)+'/managed-identity.js"></script>')
        .replace(bankPattern,(_,start)=>start+inline(visible))
        .replace('/* session-data */ null',()=>inline(info)).replace('/* managed-client */',()=>adapter);
    return bytesResponse(page,'text/html; charset=utf-8',{'X-Frame-Options':'SAMEORIGIN'});
}
async function studentPaper(request,env,key,path,ctx,page=false) {
    const identity=await ctx.student();
    let row=await paperRow(env,key);
    if (!row.uid||row.uid!==identity.uid||row.room!==identity.room) fail('这份答卷属于其他班级学号。',403);
    if (page) return paperPage(row,ctx);
    const [action,mediaKey]=path, post=request.method==='POST';
    if (action==='status'&&!post) return json({submitted:row.submitted,gradeVersion:row.grade_version});
    if (action==='media'&&path.length===2) {
        if (!/^[a-f0-9-]{16,64}$/.test(mediaKey)) fail('附件编号无效。');
        if (!post) return mediaFile(env,key,mediaKey);
        if (!row.started||row.submitted) fail('当前答卷已停止接收附件。',409);
        const bytes=await readBytes(request,32*1048576);
        const mime=(request.headers.get('Content-Type')||'').split(';')[0].toLowerCase();
        const existing=await stmt(env,'SELECT mime,size FROM dual_paper_media WHERE attempt=? AND key=?',key,mediaKey).first();
        if (!existing) await env.DB.batch(mediaStatements(env,key,mediaKey,mime,bytes));
        else if (existing.mime!==mime||existing.size!==bytes.length) fail('附件编号重复。',409);
        return json({ok:true});
    }
    if (action==='start'&&post) {
        if (!row.started) {
            admission(row);
            const start=Date.now(),deadline=Math.min(start+row.minutes*60000,row.closes||Infinity);
            await stmt(env,'UPDATE dual_paper_attempts SET started=?,deadline=? WHERE id=? AND started IS NULL',start,deadline,key).run();
            row=await paperRow(env,key);
        }
        return json({openedAt:row.started,deadline:row.deadline,submitted:row.submitted});
    }
    if ((action==='save'||action==='submit')&&post) {
        if (!row.started) fail('请先进入考试。',409);
        if (!row.submitted) {
            const b=await body(request,2*1048576);
            const keys=await all(env,'SELECT key FROM dual_paper_media WHERE attempt=?',key);
            const work=checkedWork(parse(row.snapshot),b.work,new Set(keys.map(r=>r.key)));
            const content=dump(work),changed=content!==row.work;
            if (row.revision!==b.revision && changed) fail('答卷已在另一页面更新，请刷新。',409);
            if (changed||action==='submit') {
                const now=Date.now();
                const final=action==='submit';
                const revisionMatch=final?'(revision=? OR work=?)':'revision=?';
                const saved=await stmt(env,'UPDATE dual_paper_attempts SET work=?,revision=revision+1,submitted=? WHERE id=? AND '+revisionMatch+' AND submitted IS NULL AND deadline>?',content,final?now:null,key,row.revision,...(final?[content]:[]),now).run();
                row=await paperRow(env,key);
                if (!saved.meta.changes&&!row.submitted&&row.work!==content) fail('答卷已在另一页面更新，请刷新。',409);
                if (row.submitted) {
                    const used=dump(Object.values(parse(row.work).mediaRefs).flat().map(v=>v.key));
                    const unused=' FROM dual_paper_media WHERE attempt=? AND key NOT IN (SELECT value FROM json_each(?))';
                    if (await stmt(env,'SELECT 1'+unused+' LIMIT 1',key,used).first()) {
                        await stmt(env,'DELETE'+unused,key,used).run();
                    }
                }
            }
        }
        // The paper is the durable draft. Management pages reconcile live progress when opened.
        if (row.submitted) await sync(row,ctx);
        return json({revision:row.revision,submitted:row.submitted});
    }
    fail('入口不存在。',404);
}
export async function routePapers(request,env,url,ctx) {
    const path=url.pathname.split('/').filter(Boolean),[top,kind,key]=path, post=request.method==='POST';
    if (!['GET','POST'].includes(request.method)) return null;
    if (top==='api'&&kind==='class'&&key==='papers'&&!post) {
        if (url.searchParams.get('course')==='ds') return json({papers:[]});
        const list=await publishedList(env);
        return json({papers:list.papers.map(p=>({...p,url:apiBase(ctx)+p.url}))});
    }
    if (top==='api'&&kind==='class'&&key==='enter-paper'&&post) {
        const identity=await ctx.student(), b=await body(request);
        const entered=await enterPaper(env,text(b.id,'试卷编号',300),identity);
        return json({url:apiBase(ctx)+entered.url});
    }
    if (top==='class-enter' && kind && !post) {
        const ticket=await stmt(env,'DELETE FROM dual_paper_tickets WHERE digest=? AND expires>? RETURNING attempt,identity',await digest(kind),Date.now()).first();
        if (!ticket) fail('入场链接已使用或过期，请从课程首页重新进入。',403);
        const cookie=await ctx.issueStudentCookie(parse(ticket.identity));
        return redirect(apiBase(ctx)+'/class-open/'+ticket.attempt,{'Set-Cookie':cookie});
    }
    if (top==='class-open' && /^[a-f0-9]{32}$/.test(kind||'') && !post) {
        // Loading a first-party document ends the cross-site redirect chain before Strict cookies are needed.
        const target=apiBase(ctx)+'/paper/'+kind;
        return bytesResponse('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>正在进入试卷</title><a href="'+target+'">进入试卷</a><script>location.replace('+dump(target)+')</script></html>','text/html; charset=utf-8');
    }
    if (top==='exam' && kind && !post) return redirect(webBase(ctx)+'/oop-platform.html?exam='+encodeURIComponent(kind));
    if (top==='paper' && kind && !post) return studentPaper(request,env,kind,[],ctx,true);
    if (top==='api'&&kind==='paper'&&key) return studentPaper(request,env,key,path.slice(3),ctx);
    if (top==='api'&&kind==='admin') return administer(request,env,path.slice(2),ctx);
    if (top==='admin' && !post) {
        await ctx.requireTeacher();
        let page=await assetText(ctx,'/admin.html');
        if (!page.includes('返回班级管理')) page=page.replace('<div class="local">','<a style="color:inherit;padding:8px 16px" href="'+apiBase(ctx)+'/teacher">← 返回班级管理</a><div class="local">');
        return bytesResponse(page.replace('</head>','<style>#stop{display:none!important}</style></head>'),'text/html; charset=utf-8');
    }
    return null;
}
