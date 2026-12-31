const upstream = 'https://cqcd-vote-app.vercel.app'
const site = 'https://cqcd-trip-a7e7c5.netlify.app'
const fail = (status,error) => Response.json({error},{status,headers:{'Cache-Control':'private, no-store'}})
export default async function vote(request) {
  const url = new URL(request.url)
  if (url.origin !== site || !/^\/(api|images|uploads)\//.test(url.pathname)) return fail(404,'无效入口')
  const method = request.method
  const write = !['GET','HEAD'].includes(method)
  if (write && (!url.pathname.startsWith('/api/') || !['POST','PUT','DELETE'].includes(method))) return fail(405,'无效操作')
  if (write && request.headers.get('Origin') !== site) return fail(403,'非法来源')
  const headers = new Headers()
  for (const k of ['Accept','Content-Type','X-CSRF-Token','If-None-Match','If-Modified-Since']) {
    if(request.headers.has(k)) headers.set(k,request.headers.get(k))
  }
  const sid = (request.headers.get('Cookie') || '').split(/;\s*/).find(x=>/^__Host-sid=[a-zA-Z0-9_-]+$/.test(x))
  if (sid) headers.set('Cookie',sid)
  if (write) headers.set('Origin',upstream)
  try {
    const result = await fetch(upstream + url.pathname + url.search, {
      method, headers, duplex:"half", body:write ? request.body : undefined, redirect:'manual'
    })
    if (result.status >= 300 && result.status < 400 && result.status !== 304) return fail(502,'上游重定向异常')
    const out = new Headers({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"})
    for (const k of ['Content-Type','Content-Disposition','Retry-After','ETag','Last-Modified']) {
      if(result.headers.has(k)) out.set(k,result.headers.get(k))
    }
    if (result.ok && /^\/(images|uploads)\//.test(url.pathname)) {
      out.set('Cache-Control','private, max-age=3600')
      out.set('Vary','Cookie')
    }
    const cookie = result.headers.get('set-cookie')
    if (cookie?.startsWith('__Host-sid=') && /;\s*Secure/i.test(cookie) && /;\s*HttpOnly/i.test(cookie)) out.set('Set-Cookie',cookie)
    return new Response(result.body,{status:result.status, headers:out})
  } catch { return fail(502,'服务超时，请刷新重试') }
}
export const config = { path: ['/api/*','/images/*','/uploads/*'] }
