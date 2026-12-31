import { Hono } from 'hono'
import type { Bindings } from '../lib/types'
import { hashPassword, verifyPassword, generateSessionId, getSessionCookie, clearSessionCookie, getSessionIdFromCookie, getCurrentUser } from '../lib/auth'
import { initAdminTables, initUserTables } from '../lib/db'
import { fetchActivePopups } from '../lib/popup'

const apiRoutes = new Hono<{ Bindings: Bindings }>()

apiRoutes.post('/api/auth/register', async (c) => {
  try {
    const { name, phone, password, privacy_agreed, marketing_agreed } = await c.req.json();
    if (!name || !phone || !password) {
      return c.json({ ok: false, error: '모든 항목을 입력해주세요.' }, 400);
    }
    if (password.length < 4) {
      return c.json({ ok: false, error: '비밀번호는 4자리 이상이어야 합니다.' }, 400);
    }
    if (!privacy_agreed) {
      return c.json({ ok: false, error: '개인정보 수집·이용에 동의해주세요.' }, 400);
    }

    await initUserTables(c.env.DB);

    // Check existing
    const existing = await c.env.DB.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first();
    if (existing) {
      return c.json({ ok: false, error: '이미 가입된 번호입니다. 로그인해 주세요.' }, 409);
    }

    const now = new Date().toISOString();
    const passwordHash = await hashPassword(password);
    const result = await c.env.DB.prepare(
      'INSERT INTO users (name, phone, password_hash, privacy_agreed, privacy_agreed_at, marketing_agreed, marketing_agreed_at, is_active) VALUES (?, ?, ?, 1, ?, ?, ?, 1)'
    ).bind(name, phone, passwordHash, now, marketing_agreed ? 1 : 0, marketing_agreed ? now : null).run();

    const userId = (result.meta as any).last_row_id;
    const sessionId = generateSessionId();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(sessionId, userId, expiresAt).run();

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': getSessionCookie(sessionId),
      },
    });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '서버 오류' }, 500);
  }
})

apiRoutes.post('/api/auth/login', async (c) => {
  try {
    const { phone, password } = await c.req.json();
    if (!phone || !password) {
      return c.json({ ok: false, error: '휴대폰 번호와 비밀번호를 입력해주세요.' }, 400);
    }

    await initUserTables(c.env.DB);

    const user = await c.env.DB.prepare('SELECT id, name, phone, password_hash FROM users WHERE phone = ? AND is_active = 1').bind(phone).first<{ id: number; name: string; phone: string; password_hash: string }>();
    if (!user) {
      return c.json({ ok: false, error: '가입되지 않은 번호입니다.' }, 401);
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      return c.json({ ok: false, error: '비밀번호가 올바르지 않습니다.' }, 401);
    }

    const sessionId = generateSessionId();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(sessionId, user.id, expiresAt).run();

    return new Response(JSON.stringify({ ok: true, user: { name: user.name } }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': getSessionCookie(sessionId),
      },
    });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '서버 오류' }, 500);
  }
})

apiRoutes.get('/api/auth/me', async (c) => {
  const user = await getCurrentUser(c.env.DB, c.req.header('cookie'));
  if (!user) return c.json({ ok: false, user: null });
  return c.json({ ok: true, user });
})

// Support both GET and POST for logout
const handleLogout = async (c: any) => {
  const sessionId = getSessionIdFromCookie(c.req.header('cookie'));
  if (sessionId) {
    try { await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run(); } catch {}
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Set-Cookie': clearSessionCookie(),
    },
  });
};
apiRoutes.post('/api/auth/logout', handleLogout)
apiRoutes.get('/api/auth/logout', handleLogout)

// ============================================================
// CONSULTATIONS API (상담문의)
// ============================================================
// 접수번호(6자리, 혼동되는 문자 I/O/0/1 제외) — 환자가 /consultations/check 에서 답변 확인용
const LOOKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateLookupCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += LOOKUP_ALPHABET[b % LOOKUP_ALPHABET.length];
  return out;
}

apiRoutes.post('/api/consultations', async (c) => {
  await initAdminTables(c.env.DB);
  try {
    const { name, phone, treatment, message } = await c.req.json();
    if (!name || !phone) {
      return c.json({ ok: false, error: '이름과 연락처를 입력해주세요.' }, 400);
    }
    // 접수번호 생성 (중복 시 재시도)
    let code = generateLookupCode();
    for (let i = 0; i < 5; i++) {
      const dup = await c.env.DB.prepare('SELECT 1 FROM consultations WHERE lookup_code = ?').bind(code).first();
      if (!dup) break;
      code = generateLookupCode();
    }
    await c.env.DB.prepare(
      'INSERT INTO consultations (name, phone, treatment, message, lookup_code) VALUES (?, ?, ?, ?, ?)'
    ).bind(String(name).trim(), String(phone).trim(), treatment || null, message || null, code).run();
    return c.json({ ok: true, code });
  } catch (e: any) {
    return c.json({ ok: false, error: '오류가 발생했습니다.' }, 500);
  }
})

// ============================================================
// NOTICES API (공지사항 — 공개)
// ============================================================
apiRoutes.get('/api/notices', async (c) => {
  await initAdminTables(c.env.DB);
  try {
    const result = await c.env.DB.prepare(
      'SELECT id, title, content, category, is_pinned, view_count, created_at FROM notices WHERE is_published = 1 ORDER BY is_pinned DESC, created_at DESC'
    ).all();
    return c.json({ ok: true, notices: result.results || [] });
  } catch {
    return c.json({ ok: true, notices: [] });
  }
})

// 팝업 공지 조회 — 레거시 경로 (→ /api/popup-notices로 통합)
apiRoutes.get('/api/notices/popup', async (c) => {
  await initAdminTables(c.env.DB);
  try {
    const result = await c.env.DB.prepare(
      'SELECT id, title, content, category, image, created_at FROM notices WHERE is_published = 1 AND is_popup = 1 ORDER BY is_pinned DESC, created_at DESC LIMIT 1'
    ).all();
    // notices(1건)는 기존 형태 유지, popups에 이미지 팝업 최대 5건 추가
    return c.json({ ok: true, notices: result.results || [], popups: await fetchActivePopups(c.env.DB) });
  } catch {
    return c.json({ ok: true, notices: [], popups: [] });
  }
})

apiRoutes.get('/api/notices/:id', async (c) => {
  await initAdminTables(c.env.DB);
  const id = c.req.param('id');
  try {
    await c.env.DB.prepare('UPDATE notices SET view_count = view_count + 1 WHERE id = ? AND is_published = 1').bind(id).run();
    const notice = await c.env.DB.prepare(
      'SELECT id, title, content, category, is_pinned, view_count, created_at FROM notices WHERE id = ? AND is_published = 1'
    ).bind(id).first();
    if (!notice) return c.json({ ok: false, error: '공지사항을 찾을 수 없습니다.' }, 404);
    return c.json({ ok: true, notice });
  } catch {
    return c.json({ ok: false, error: '오류가 발생했습니다.' }, 500);
  }
})

// ============================================================
// R2 IMAGE UPLOAD / SERVE (블로그 이미지 무제한 업로드)
// ============================================================
import { getAdminFromCookie } from '../lib/db'
import { IMG_WIDTHS } from '../lib/img'
import { casePhotoAccess, PRIVATE_NO_STORE } from '../lib/case-photos'

// Upload — multipart/form-data
apiRoutes.post('/api/admin/upload', async (c) => {
  const admin = await getAdminFromCookie(c.env.DB, c.req.header('cookie'));
  if (!admin) return c.json({ ok: false, error: '인증 필요' }, 401);

  try {
    const formData = await c.req.formData();
    const file = formData.get('file') as File | null;
    if (!file) return c.json({ ok: false, error: '파일이 없습니다' }, 400);

    // Validate: image only
    if (!file.type.startsWith('image/')) {
      return c.json({ ok: false, error: '이미지 파일만 업로드 가능합니다' }, 400);
    }

    // Generate unique key — support folder param (blog, cases, etc.)
    const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
    const timestamp = Date.now().toString(36);
    const rand = Math.random().toString(36).substring(2, 8);
    const folder = (formData.get('folder') as string) || 'blog';
    const safeFolder = folder.replace(/[^a-z0-9-]/gi, '');
    const key = `${safeFolder}/${timestamp}-${rand}.${ext}`;

    // Upload to R2
    await c.env.R2.put(key, file.stream(), {
      httpMetadata: {
        contentType: file.type,
        cacheControl: 'public, max-age=31536000, immutable',
      },
      customMetadata: {
        originalName: file.name,
        uploadedBy: admin.name || 'admin',
        uploadedAt: new Date().toISOString(),
      },
    });

    const url = `/r2/${key}`;
    return c.json({ ok: true, url, key, name: file.name, size: file.size });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '업로드 실패' }, 500);
  }
})

// Multi-upload — multiple files at once
apiRoutes.post('/api/admin/upload-multi', async (c) => {
  const admin = await getAdminFromCookie(c.env.DB, c.req.header('cookie'));
  if (!admin) return c.json({ ok: false, error: '인증 필요' }, 401);

  try {
    const formData = await c.req.formData();
    const files = formData.getAll('files') as File[];
    if (!files.length) return c.json({ ok: false, error: '파일이 없습니다' }, 400);

    const results: any[] = [];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;

      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const timestamp = Date.now().toString(36);
      const rand = Math.random().toString(36).substring(2, 8);
      const key = `blog/${timestamp}-${rand}.${ext}`;

      await c.env.R2.put(key, file.stream(), {
        httpMetadata: {
          contentType: file.type,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          originalName: file.name,
          uploadedBy: admin.name || 'admin',
          uploadedAt: new Date().toISOString(),
        },
      });

      results.push({ url: `/r2/${key}`, key, name: file.name, size: file.size });
    }

    return c.json({ ok: true, files: results });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '업로드 실패' }, 500);
  }
})

// Serve R2 images — public, cached
// ?w=640|1600 → 화면용 WebP 사본(R2 v/<폭>/<원본키>)이 있으면 사본을, 없으면 원본을 준다 (src/lib/img.ts)
// 치료 사례 사진(cases/)은 치료 전만 공개, 치료 후는 회원·관리자만 (src/lib/case-photos.ts)
apiRoutes.get('/r2/*', async (c) => {
  const key = c.req.path.replace('/r2/', '');
  if (!key) return c.notFound();

  let access: Awaited<ReturnType<typeof casePhotoAccess>>;
  try {
    access = await casePhotoAccess(c.env.DB, key, c.req.header('cookie'));
  } catch {
    // 전후를 판별하지 못하면 열어 주지 않는다
    return new Response('Service Unavailable', { status: 503, headers: { 'Cache-Control': PRIVATE_NO_STORE } });
  }
  if (access === 'deny') {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': PRIVATE_NO_STORE, 'X-Robots-Tag': 'noindex' } });
  }

  try {
    const w = parseInt(c.req.query('w') || '0', 10);
    const want = (IMG_WIDTHS as readonly number[]).includes(w) && !key.startsWith('v/') ? w : 0;
    const variant = want ? await c.env.R2.get(`v/${want}/${key}`) : null;
    const object = variant || await c.env.R2.get(key);
    if (!object) return c.notFound();

    const headers = new Headers();
    headers.set('Content-Type', object.httpMetadata?.contentType || 'image/jpeg');
    if (access === 'private') {
      headers.set('Cache-Control', PRIVATE_NO_STORE);
      headers.set('X-Robots-Tag', 'noindex');
      return new Response(object.body, { headers });
    }
    // 사본을 요청했는데 아직 없으면 원본을 주되 오래 캐시하지 않는다(사본이 생기면 곧 바뀌도록)
    // 치료 전 사진은 사례를 내리거나 전후를 바꾸면 곧 막혀야 하므로 브라우저 하루, 앞단(CDN)에는 10분만 둔다
    const longCache = access === 'before' ? 'public, max-age=86400' : 'public, max-age=31536000, immutable';
    headers.set('Cache-Control', want && !variant ? 'public, max-age=600' : longCache);
    if (access === 'before') headers.set('Cloudflare-CDN-Cache-Control', 'public, max-age=600');
    headers.set('ETag', object.httpEtag || '');

    // Conditional request support
    const ifNoneMatch = c.req.header('if-none-match');
    if (ifNoneMatch && ifNoneMatch === object.httpEtag) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(object.body, { headers });
  } catch {
    return c.notFound();
  }
})

// 화면용 사본 저장 — 관리자 화면(app.js p365Variants)이 업로드 직후 브라우저에서 줄인 WebP 를 보낸다
// key = 원본 R2 키(<폴더>/<파일>), w = 640|1600 → R2 v/<w>/<key>. 원본은 건드리지 않는다.
apiRoutes.post('/api/admin/upload-variant', async (c) => {
  const admin = await getAdminFromCookie(c.env.DB, c.req.header('cookie'));
  if (!admin) return c.json({ ok: false, error: '인증 필요' }, 401);

  try {
    const formData = await c.req.formData();
    const file = formData.get('file') as File | null;
    const key = String(formData.get('key') || '');
    const w = parseInt(String(formData.get('w') || '0'), 10);
    if (!file || !/^[a-z0-9-]+\/[\w.-]+$/i.test(key) || key.startsWith('v/') || !(IMG_WIDTHS as readonly number[]).includes(w)) {
      return c.json({ ok: false, error: '잘못된 요청' }, 400);
    }
    if (!/^image\/(webp|jpeg)$/.test(file.type) || file.size > 3 * 1024 * 1024) {
      return c.json({ ok: false, error: '사본은 WebP·JPEG 3MB 이하' }, 400);
    }
    if (!(await c.env.R2.head(key))) return c.json({ ok: false, error: '원본이 없습니다' }, 404);
    await c.env.R2.put(`v/${w}/${key}`, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
    });
    return c.json({ ok: true, key: `v/${w}/${key}` });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '사본 저장 실패' }, 500);
  }
})

// Delete R2 image
apiRoutes.delete('/api/admin/upload/:key{.+}', async (c) => {
  const admin = await getAdminFromCookie(c.env.DB, c.req.header('cookie'));
  if (!admin) return c.json({ ok: false, error: '인증 필요' }, 401);

  const key = c.req.param('key');
  try {
    await c.env.R2.delete(key);
    // 화면용 사본도 함께 지운다(없으면 무시)
    if (!key.startsWith('v/')) await c.env.R2.delete(IMG_WIDTHS.map((w) => `v/${w}/${key}`)).catch(() => {});
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '삭제 실패' }, 500);
  }
})

// List uploaded images
apiRoutes.get('/api/admin/uploads', async (c) => {
  const admin = await getAdminFromCookie(c.env.DB, c.req.header('cookie'));
  if (!admin) return c.json({ ok: false, error: '인증 필요' }, 401);

  try {
    const folder = c.req.query('folder') || 'blog';
    const safeFolder = folder.replace(/[^a-z0-9-]/gi, '');
    const list = await c.env.R2.list({ prefix: `${safeFolder}/`, limit: 200 });
    const files = list.objects.map(obj => ({
      key: obj.key,
      url: `/r2/${obj.key}`,
      size: obj.size,
      uploaded: obj.uploaded?.toISOString(),
    }));
    return c.json({ ok: true, files });
  } catch (e: any) {
    return c.json({ ok: false, error: e.message || '조회 실패' }, 500);
  }
})

// ============================================================
// PUBLIC API: 활성 팝업 공지 가져오기 (홈페이지 팝업용)
// ============================================================
apiRoutes.get('/api/popup-notices', async (c) => {
  try {
    await initAdminTables(c.env.DB);
    const result = await c.env.DB.prepare(
      'SELECT id, title, content, category, image FROM notices WHERE is_popup = 1 AND is_published = 1 ORDER BY is_pinned DESC, created_at DESC LIMIT 1'
    ).all();
    // notices(1건)는 기존 형태 유지(구버전 app.js 캐시 호환), popups = 동시 표시할 이미지 팝업 최대 5건
    return c.json({ ok: true, notices: result.results || [], popups: await fetchActivePopups(c.env.DB) });
  } catch {
    return c.json({ ok: true, notices: [], popups: [] });
  }
})

export default apiRoutes
