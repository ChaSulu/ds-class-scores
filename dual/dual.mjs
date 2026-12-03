import {routeClass, requireTeacher, requestIdentity, saveManagedSummary, issueManagedStudentCookie} from './classroom.mjs';
import {routePapers,publishedAttempts} from './papers.mjs';

const publicBase='https://chasulu.w7s.cloud/ds-class-scores/dual';
const webBase='https://chasulu.github.io/ds-practice-room/dual/';
const publicFiles=new Map([
  ['/teacher','teacher.html'],['/teacher.js','teacher.js'],['/teacher.css','teacher.css'],
  ['/admin','admin.html'],['/admin.js','admin.js'],['/admin.css','admin.css'],
  ['/managed-identity.js','managed-identity.js'],['/managed.js','managed.js'],
  ['/oop-runner.js','oop-runner.js'],['/oop-judge.js','oop-judge.js'],
  ['/oop-python/runtime.js','oop-python/runtime.js']
]);
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8'};

export function isDualPath(path) {
  return /^\/(?:ds-class-scores\/)?dual(?:\/|$)/.test(path);
}

export async function handleDual(request, env, legacy, options={}) {
  const original=new URL(request.url);
  const base=options.base || publicBase, web=options.web || webBase;
  const url=new URL(original.href);
  url.pathname=original.pathname.replace(/^\/(?:ds-class-scores\/)?dual(?:\/|$)/,'/');
  const api=url.pathname.startsWith('/api/class/');
  const origin=request.headers.get('Origin');
  const permitted=!origin || origin===new URL(base).origin || (api && origin===new URL(web).origin);
  if (!permitted && (request.method==='OPTIONS' || !['GET','HEAD'].includes(request.method))) {
    return Response.json({error:'请求来源不匹配。'},{status:403});
  }
  const compatibility={...legacy,base,web};
  async function assets(path) {
    const file=publicFiles.get(path) || path.replace(/^\//,'');
    if (file.includes('..') || !/^[\p{L}\p{N}._/（）·-]+$/u.test(file)) throw Object.assign(Error('资源路径无效。'),{status:400});
    const load=options.assets || legacy.assets;
    if (!load && file==='oop-python/runtime.js') return Response.redirect(new URL(file,web).href,302);
    const res=load?await load(file):await fetch(new URL(file,web).href,{redirect:'follow'});
    if (res.status>=300 && res.status<400) return res;
    if(!res.ok) return new Response('资源暂不可用',{status:res.status});
    const mime=types[file.split('.').pop()] || res.headers.get('Content-Type') || 'application/octet-stream';
    return new Response(res.body,{headers:{'Content-Type':mime,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'}});
  }
  let teacherIdentity, studentIdentity;
  const ctx={...compatibility,assets,
    requireTeacher:()=>teacherIdentity??=requireTeacher(request,env,compatibility),
    student:()=>studentIdentity??=requestIdentity(request,env,compatibility),
    syncManaged:(who,summary)=>saveManagedSummary(env,who,summary),
    issueStudentCookie:who=>issueManagedStudentCookie(env,who)};
  let result;
  try {
    if(request.method==='OPTIONS') {
      result=new Response(null,{status:204});
    } else if(url.pathname==='/' && request.method==='GET') {
      result=Response.redirect(web,302);
    } else if(url.pathname==='/api/class/info' && request.method==='GET') {
      result=Response.json({app:'two-course-class',storage:'D1'});
    } else {
      if(request.method==='GET' && (url.searchParams.get('course')||'oop')==='oop') {
        const board=['/api/class/rank','/api/teacher/rank'].includes(url.pathname);
        const dashboard=['/api/teacher/state','/api/admin/state','/api/admin/export'].includes(url.pathname);
        const paper=url.searchParams.get('paper')||'';
        if(dashboard || (board && paper.startsWith('published:'))) {
          const who=url.pathname==='/api/class/rank'?await ctx.student():await ctx.requireTeacher();
          const missed=await publishedAttempts(env,who.room,board?paper.slice('published:'.length):null);
          for(const entry of missed) await ctx.syncManaged(entry.who,entry.payload);
        }
      }
      result=await routePapers(request,env,url,ctx) || await routeClass(request,env,url,compatibility);
      if(!result && request.method==='GET' && publicFiles.has(url.pathname)) result=await assets(url.pathname);
      if(!result) result=Response.json({error:'入口不存在。'},{status:404});
    }
  } catch(e) {
    const status=Number.isInteger(e?.status)?e.status:500;
    result=e instanceof Response?e:Response.json({error:status<500?e.message:'服务暂不可用，请稍后重试。'},{status});
  }
  const out=new Response(result.body,result);
  out.headers.set('X-Content-Type-Options','nosniff');
  out.headers.set('Referrer-Policy','no-referrer');
  if(!out.headers.has('Cache-Control')) out.headers.set('Cache-Control','no-store');
  if(url.pathname==='/teacher' || url.pathname.startsWith('/paper/') || url.pathname==='/admin') out.headers.set('X-Frame-Options','DENY');
  if(api && permitted && origin) {
    out.headers.set('Access-Control-Allow-Origin',origin);
    out.headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    out.headers.set('Access-Control-Allow-Headers','Authorization, Content-Type');
    out.headers.set('Access-Control-Expose-Headers','Retry-After');
    out.headers.append('Vary','Origin');
  }
  return out;
}
