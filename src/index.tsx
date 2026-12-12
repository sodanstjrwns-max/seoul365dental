// ============================================================
// Seoul365 Dental — Main Entry Point
// Modular architecture: routes split into separate files
// ============================================================
import { Hono } from 'hono'
import { renderer, setCurrentSeoSettings } from './renderer'
import type { Bindings } from './lib/types'
import { getAllSeoSettings, getSetting, initSettingsTable } from './lib/db'
import { phraseBreaks } from './lib/phrase'
import { htmlPass } from './lib/html-pass'

// Route modules
import home from './routes/home'
import treatmentRoutes from './routes/treatments'
import doctorRoutes from './routes/doctors'
import pageRoutes from './routes/pages'
import apiRoutes from './routes/api'
import adminRoutes from './routes/admin'
import statsRoutes from './routes/stats'
import blogRoutes from './routes/blog'
import seoRoutes from './routes/seo'
import areaRoutes from './routes/area'
import eventRoutes from './routes/event'
import ruRoutes from './routes/ru'
// v3 SEO Super Upgrade routes
import answersRoutes from './routes/answers'
import compareRoutes from './routes/compare'
import guidesRoutes from './routes/guides'
import stationsRoutes from './routes/stations'
import intlRoutes from './routes/intl'
// v4 SEO Super Upgrade routes
import reviewsRoutes from './routes/reviews'
import proceduresRoutes from './routes/procedures'
import insuranceRoutes from './routes/insurance'
import whyusRoutes from './routes/whyus'
import eventsRoutes from './routes/events'

// v6 D-Tier — High-Intent Commercial Pages
import commercialRoutes from './routes/commercial'

const app = new Hono<{ Bindings: Bindings }>()

// ── 옛 도메인 → 대표 도메인 301 (2026-11-10) ──
// seoul365dental.com(www·m 포함)은 이 Pages 프로젝트의 커스텀 도메인이라 새 사이트가 200 으로 그대로 보였다
// (canonical 만 seoul365dc.kr). 네이버 플레이스·구글 프로필이 옛 주소를 가리켜 검색 신호가 갈리므로
// 같은 경로·쿼리로 https://seoul365dc.kr 에 301 한다. 다른 라우트보다 먼저 실행돼야 한다.
//  - GET·HEAD 만: 옛 주소로 열어 둔 화면에서 보내는 폼·API 요청(POST, /api/)은 그대로 처리한다.
//  - /static/*·파비콘 등 정적 파일은 _routes.json 에서 워커를 거치지 않아 옛 주소에서도 200 이다.
//  - seoul365dental.co.kr·서울365치과.com 은 이 프로젝트에 연결돼 있지 않다(밖에서 루트로 301) — 여기서 다룰 수 없다.
const CANONICAL_ORIGIN = 'https://seoul365dc.kr'
const LEGACY_HOSTS = new Set(['seoul365dental.com', 'www.seoul365dental.com', 'm.seoul365dental.com'])
app.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if (LEGACY_HOSTS.has(url.hostname) && (c.req.method === 'GET' || c.req.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
    // 끝 슬래시는 여기서 같이 정리해 한 번에 도착하게 한다(아래 정규화와 같은 규칙)
    const path = url.pathname !== '/' && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname
    return c.redirect(`${CANONICAL_ORIGIN}${path}${url.search}`, 301)
  }
  await next()
})

// ── IndexNow Key File (.txt) — Must be FIRST before any other route ──
// Hono's /:param.txt pattern is unreliable; handle .txt requests at top level
app.get('/:filename{.+\\.txt$}', async (c, next) => {
  const filename = c.req.param('filename');
  // robots.txt는 seoRoutes에서 처리 → 여기서 스킵
  // robots.txt, llms.txt, llms-full.txt → seoRoutes에서 처리
  if (filename === 'robots.txt' || filename === 'llms.txt' || filename === 'llms-full.txt') return next();
  const key = filename.replace('.txt', '');
  try {
    await initSettingsTable(c.env.DB);
    const indexNowKey = await getSetting(c.env.DB, 'INDEXNOW_KEY', c.env.INDEXNOW_KEY || '');
    if (indexNowKey && key === indexNowKey) {
      return new Response(indexNowKey, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  } catch {}
  // Not an IndexNow key — fall through to 404
  return c.notFound();
})

// ── Naver Search Advisor HTML Verification File ──
app.get('/naverc88e4f49632c4e687edac6645aeef061.html', (c) => {
  return c.html('naverc88e4f49632c4e687edac6645aeef061');
})

// ── Trailing Slash Normalization (SEO: URL 통일) ──
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  // A4 canonical 정합성: www → non-www 301 통일 (대표 URL = https://seoul365dc.kr)
  // 같은 페이지가 www/비www 두 주소로 존재하면 평가 점수가 분산됨
  if (url.hostname.startsWith('www.')) {
    const bare = url.hostname.slice(4); // "www." 제거
    return c.redirect(`https://${bare}${url.pathname}${url.search}`, 301);
  }
  // trailing slash 제거 통일
  if (url.pathname !== '/' && url.pathname.endsWith('/') && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/static/')) {
    // 앞의 // 도 하나로 — 그대로 두면 //다른주소/ 가 다른 사이트로 나간다
    const clean = '/' + url.pathname.replace(/^\/+|\/+$/g, '') + url.search;
    return c.redirect(clean, 301);
  }
  await next();
})

// ── Global Middleware — Security Headers (SEO Checklist 1-3) ──
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'SAMEORIGIN');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  c.header('X-XSS-Protection', '1; mode=block');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  // 미리보기 호스트(*.pages.dev)는 색인 제외 — 운영 도메인(seoul365dc.kr)에는 영향 없음 (2026-11-04)
  if (new URL(c.req.url).hostname.endsWith('.pages.dev')) c.header('X-Robots-Tag', 'noindex');

  // v8: HTML 엣지 캐싱 — 크롤러 TTFB 단축 + Cloudflare 엣지 캐시 활용
  // (콘텐츠 페이지만; admin/api/인증 관련은 no-store)
  const p = new URL(c.req.url).pathname;
  const isPrivate = p.startsWith('/admin') || p.startsWith('/api/') || p === '/login' || p === '/register';
  if (!c.res.headers.get('Cache-Control')) {
    if (isPrivate) {
      c.header('Cache-Control', 'no-store');
    } else if (c.res.status === 200 && (c.res.headers.get('Content-Type') || '').includes('text/html')) {
      c.header('Cache-Control', 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400');
    }
  }
})

// SEO settings middleware: load from DB + env, inject into renderer context
app.use('*', async (c, next) => {
  // Skip for API and static routes
  const path = c.req.path;
  if (path.startsWith('/api/') || path.startsWith('/static/') || path === '/robots.txt' || path.startsWith('/sitemap')) {
    return next();
  }
  try {
    const seoSettings = await getAllSeoSettings(c.env.DB, c.env as any);
    setCurrentSeoSettings(seoSettings);
  } catch {
    setCurrentSeoSettings({});
  }
  await next();
})

// ── 의미 단위 줄바꿈 (2026-11-04 리디자인) ──
// HTML 응답의 h1~h3 를 문장·절 단위 inline-block 덩어리로 감싸 제목이 의미 중간에서 끊기지 않게 한다.
// 관리자·API·정적·비HTML·리디렉션은 건드리지 않는다. 글자 자체는 바뀌지 않는다(크롤러·AEO 영향 없음).
app.use('*', async (c, next) => {
  await next();
  const p = c.req.path;
  if (p.startsWith('/admin') || p.startsWith('/api/') || p.startsWith('/static/')) return;
  const ct = c.res.headers.get('Content-Type') || '';
  if (!ct.includes('text/html') || (c.res.status >= 300 && c.res.status < 400)) return;
  try {
    const html = await c.res.text();
    // htmlPass: 날짜 추적 템플릿을 건드리지 않고 입히는 손질(카드 사진 가벼운 사본·글 끝 상담 버튼 측정 속성) — src/lib/html-pass.ts
    c.res = new Response(htmlPass(p, phraseBreaks(html)), { status: c.res.status, headers: c.res.headers });
  } catch {}
})

app.use(renderer)

// ── Route Registration ───────────────────────────────────
// Order matters: more specific routes first

// Public pages
app.route('/', home)
app.route('/', treatmentRoutes)
app.route('/', doctorRoutes)
app.route('/', pageRoutes)
app.route('/', areaRoutes)
app.route('/', eventRoutes)
app.route('/', ruRoutes)

// v3 SEO Super Upgrade — AI Answer Hub, Compare, Guides, Stations, International
app.route('/', answersRoutes)
app.route('/', compareRoutes)
app.route('/', guidesRoutes)
app.route('/', stationsRoutes)
app.route('/', intlRoutes)

// v4 SEO Super Upgrade — Reviews, HowTo Procedures, Insurance, WhyUs, Events
app.route('/', reviewsRoutes)
app.route('/', proceduresRoutes)
app.route('/', insuranceRoutes)
app.route('/', whyusRoutes)
app.route('/', eventsRoutes)

// v6 D-Tier — High-Intent Commercial Pages (/prices, /emergency, /night-clinic)
app.route('/', commercialRoutes)

// API endpoints
app.route('/', apiRoutes)

// Admin & Blog (includes admin pages + API)
app.route('/', adminRoutes)
app.route('/', statsRoutes)
app.route('/', blogRoutes)

// SEO (sitemap, robots, privacy, terms, 404)
app.route('/', seoRoutes)

// ── Custom 404 Page ────────────────────────────────────
app.notFound((c) => {
  c.status(404); // soft-404 방지: 반드시 HTTP 404 상태코드 반환 (SEO 필수)
  c.header('X-Robots-Tag', 'noindex');
  return c.render(
    <section class="phead" style="min-height:70vh;display:flex;align-items:center">
      <div class="wrap phead-in" style="grid-template-columns:1fr;text-align:center">
        <div class="phead-text">
          <p class="eyebrow no-bar" style="justify-content:center">404 NOT FOUND</p>
          <h1 class="display-xl">페이지를 찾을 수 없습니다</h1>
          <p class="lead" style="margin-inline:auto">요청하신 페이지가 존재하지 않거나 이동되었습니다.</p>
          <div class="phead-cta" style="justify-content:center">
            <a href="/" class="btn btn-primary">홈으로 가기</a>
            <a href="/treatments" class="btn btn-light">진료 안내</a>
          </div>
        </div>
      </div>
    </section>,
    { title: '404 - 페이지를 찾을 수 없습니다 | 서울365치과', noindex: true }
  )
})

export default app
